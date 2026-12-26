// คู่มือ 90 วันของพันธมิตรจังหวัด (backend /agent/playbook · grant_partner_playbook_pb1.sql)
// แผน 90 วัน + เช็กลิสต์ของจังหวัด · สคริปต์เข้าพบ · ตอบคำถามลูกค้า · อัตราตามแผน · จริยธรรม
// เนื้อหามาจาก backend หลังเข้าสู่ระบบเท่านั้น · ข้อสอบอยู่ที่ /nextgen77/academy/#playbook
// โหลดก่อน js/dashboard.js (ใช้ content, esc, day, num, toast, errText, province, me ตอนเรียก)
let pbView = "plan";
const PB_VIEWS = [["plan", "แผน 90 วัน"], ["script", "สคริปต์เข้าพบ"], ["faq", "ตอบคำถามลูกค้า"], ["rate", "อัตราตามแผน"], ["ethics", "จริยธรรม"]];
const PB_EXAM_URL = "/nextgen77/academy/#playbook";

/** แผนที่เสนอตอนสมัคร CEO เทียบผลจริง — เฉพาะบัญชี CEO ที่แต่งตั้งผ่านการคัดเลือก · โหลดไม่ได้หรือไม่มี = ไม่แสดง */
let pbCeo = null;
async function pbCeoPlan(at) {
  if (!can("contract")) return; if (!pbCeo) pbCeo = AgroLinkAgentAPI.get("/ceo/plans").then((r) => r.plans).catch(() => []); const name = (me.territories || []).find((t) => t.province_code === at); const p = (await pbCeo).find((x) => name && x.province === name.province_name_th && x.status !== "ended");
  const box = document.getElementById("pbCeo"); if (box && p && pbView === "plan") box.innerHTML = `<div class="panel" style="margin-bottom:14px;">${CeoPlan.html(p)}</div>`;
}
function pbPlan(d) {
  const g = d.guide; const p = d.progress;
  const done = new Map(p.checks.map((x) => [x.item_key, x]));
  const link = { exam: `<a href="${PB_EXAM_URL}" target="_blank" rel="noopener">ไปทำข้อสอบคู่มือ</a>`,
    pipeline: can("lead_own") || can("lead_view") ? '<button type="button" class="pb-go" data-pb-tab="pipeline">เปิด Pipeline</button>' : "",
    team: can("team") ? '<button type="button" class="pb-go" data-pb-tab="team">เปิดเมนูทีม</button>' : "",
    advisors: can("advisor_view") ? '<button type="button" class="pb-go" data-pb-tab="advisors">เปิดเมนูที่ปรึกษาธุรกิจจังหวัด</button>' : "",
    kpi: '<button type="button" class="pb-go" data-pb-tab="kpi">เปิดเป้าหมายและ KPI</button>' };
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const dayText = p.day_no === null ? "ยังไม่ได้ตั้งวันเริ่ม" : p.day_no < 1 ? `เริ่มในอีก ${num(1 - p.day_no)} วัน` : p.day_no > 90 ? `ครบ 90 วันแล้ว (วันที่ ${num(p.day_no)})` : `วันที่ ${num(p.day_no)} จาก 90`;
  return `<div class="panel pb-sum">
      <div><div class="muted">ทำแล้ว</div><strong>${num(p.checks.length)} / ${num(p.total)} ข้อ</strong><progress max="${p.total}" value="${p.checks.length}"></progress></div>
      <div><div class="muted">ความคืบหน้าของแผน</div><strong>${dayText}</strong></div>
      <div><div class="muted">ข้อสอบคู่มือของท่าน</div><strong>${d.exam ? (d.exam.passed_at ? "ผ่านแล้ว" : `ยังไม่ผ่าน (${num(d.exam.best_score)}/${num(d.exam.total)})`) : "ยังไม่ได้สอบ"}</strong>
        <div><a href="${PB_EXAM_URL}" target="_blank" rel="noopener">${d.exam && d.exam.passed_at ? "ดูผลสอบ" : "ทำข้อสอบ"}</a></div></div>
      ${d.can_edit ? `<div><label class="muted" for="pbStart">วันเริ่มแผน</label><div class="pb-start"><input type="date" id="pbStart" value="${p.started_on || today}"><button type="button" class="btn btn-ghost btn-sm" id="pbStartSave">${p.started_on ? "เปลี่ยน" : "ตั้งวันเริ่ม"}</button></div></div>` : p.started_on ? `<div><div class="muted">วันเริ่มแผน</div><strong>${day(p.started_on)}</strong></div>` : ""}
    </div>
    ${d.ready ? "" : '<div class="panel pb-warn">อ่านคู่มือได้แล้ว แต่ยังบันทึกเช็กลิสต์ไม่ได้ ทีมงาน AgroLink กำลังเตรียมฐานข้อมูล</div>'}
    ${g.phases.map((ph) => {
    const n = ph.items.filter((i) => done.has(i.key)).length;
    const now = p.day_no !== null && p.day_no >= ph.from && p.day_no <= ph.to;
    return `<section class="panel pb-phase ${now ? "pb-now" : ""}"><h3>${esc(ph.title)} <span class="badge ${n === ph.items.length ? "status-approved" : "status-pending"}">${num(n)}/${num(ph.items.length)}</span>${now ? ' <span class="badge status-active">ช่วงนี้</span>' : ""}</h3>
      ${ph.items.map((i) => { const x = done.get(i.key); return `<div class="pb-item"><label><input type="checkbox" data-pb-item="${i.key}" ${x ? "checked" : ""} ${d.can_edit ? "" : "disabled"}><span>${esc(i.text)}</span></label>
        <div class="pb-meta">${i.note ? `<span class="muted">${esc(i.note)}</span>` : ""}${i.link ? link[i.link] : ""}${x ? `<span class="muted">ทำแล้ว ${day(x.done_at)}${x.done_by_name ? ` โดย ${esc(x.done_by_name)}` : ""}</span>` : ""}</div></div>`; }).join("")}</section>`;
  }).join("")}
    <p class="detail-line muted">${esc(g.lfa_note)}</p>`;
}
const pbScript = ({ guide: g }) => `<p>${esc(g.script_intro)}</p>
  ${g.scripts.map((s) => `<section class="panel pb-phase"><h3>${esc(s.who)} <span class="badge status-active">${esc(s.side)}</span></h3>
    <blockquote class="pb-say">"${esc(s.say)}"</blockquote><strong>สาธิตบนมือถือหรือแท็บเล็ต</strong><ol>${s.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></section>`).join("")}
  <div class="panel pb-rule"><strong>กฎก่อนจบการสาธิต</strong><p>${esc(g.golden_rule)}</p></div>`;
const pbFaq = ({ guide: g }) => g.faq.map((x) => `<details class="panel pb-faq"><summary>${esc(x.q)}</summary><p>${esc(x.a)}</p></details>`).join("");
const pbRate = ({ guide: g }) => {
  const pc = (v) => (v === undefined ? "–" : `${v}%`);
  return `<div class="panel pb-warn"><strong>อัตราตามแผน</strong> ${esc(g.plan_note)}</div>
  <section class="panel pb-phase"><h3>ค่าธรรมเนียม 6 บริการหลัก</h3><div class="pb-scroll"><table class="ag-tbl"><thead><tr><th>บริการ</th><th class="ag-num">ค่าธรรมเนียม</th><th>ลูกค้าเป้าหมาย</th><th>บทบาท</th></tr></thead>
    <tbody>${g.rates.map((r) => `<tr><td>${esc(r.name)}</td><td class="ag-num">${r.fee}%</td><td>${esc(r.who)}</td><td>${esc(r.role)}</td></tr>`).join("")}</tbody></table></div></section>
  <section class="panel pb-phase"><h3>สูตรแบ่งค่าธรรมเนียม (คิดจากค่าธรรมเนียม 100%)</h3><div class="pb-scroll"><table class="ag-tbl"><thead><tr><th>รูปแบบ</th><th class="ag-num">AgroLink</th><th class="ag-num">CEO จังหวัดฝั่งซื้อ</th><th class="ag-num">CEO จังหวัดฝั่งขาย</th><th class="ag-num">Reward</th><th class="ag-num">Marketing</th><th>ตัวอย่าง</th></tr></thead>
    <tbody>${g.splits.map((s) => `<tr><td>${esc(s.name)}</td><td class="ag-num">${pc(s.hq)}</td>${s.both ? `<td colspan="2" style="text-align:center;">${s.both}% (ดูแลทั้งสองฝั่ง)</td>` : `<td class="ag-num">${pc(s.buyer)}</td><td class="ag-num">${pc(s.seller)}</td>`}<td class="ag-num">${pc(s.reward)}</td><td class="ag-num">${pc(s.marketing)}</td><td>${esc(s.example)}</td></tr>`).join("")}</tbody></table></div>
    ${g.split_hold_note ? `<p class="detail-line muted">${esc(g.split_hold_note)}</p>` : ""}<p class="detail-line muted">${esc(g.fund_note)}</p></section>
  <section class="panel pb-phase"><h3>ระดับ Hub รายไตรมาส <span class="badge status-pending">เป้าหมาย</span></h3><div class="pb-tier">${g.tier.levels.map((x) => `<div><strong>${esc(x.name)}</strong><span>${num(x.aps)}${x.aps ? " APS ขึ้นไป" : "–9,999 APS"}</span></div>`).join("")}</div><p class="detail-line muted">${esc(g.tier.note)}</p></section>`;
};
const pbEthics = ({ guide: g }) => `<section class="panel pb-phase"><h3>ข้อปฏิบัติที่ CEO จังหวัดและที่ปรึกษาธุรกิจจังหวัดทุกคนต้องทำตาม</h3>${g.ethics.map((x) => `<div class="pb-item"><strong>${esc(x.t)}</strong><p>${esc(x.d)}</p></div>`).join("")}</section>`;

async function playbook() {
  const at = province;
  const d = await AgroLinkAgentAPI.get(`/agent/playbook?province=${encodeURIComponent(at)}`);
  if (tab !== "playbook" || province !== at) return;
  const draw = () => {
    const g = d.guide;
    content.innerHTML = `<div class="section-title">คู่มือ 90 วันของ CEO จังหวัด</div>
      <div class="panel pb-rule"><strong>${esc(g.principle.title)}</strong><ol>${g.principle.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol><p>${esc(g.principle.note)}</p></div>
      <div class="pb-views" role="group" aria-label="หัวข้อคู่มือ">${PB_VIEWS.map(([k, n]) => `<button type="button" data-pb-view="${k}" aria-pressed="${pbView === k}">${n}</button>`).join("")}</div>
      <div id="pbCeo"></div><div id="pbBody">${{ plan: pbPlan, script: pbScript, faq: pbFaq, rate: pbRate, ethics: pbEthics }[pbView](d)}</div>`;
    pbCeoPlan(at);
    content.querySelectorAll("[data-pb-view]").forEach((b) => b.addEventListener("click", () => { pbView = b.dataset.pbView; draw(); }));
    content.querySelectorAll("[data-pb-tab]").forEach((b) => b.addEventListener("click", () => document.querySelector(`.ag-tab[data-tab="${b.dataset.pbTab}"]`).click()));
    const save = async (el, path, body, msg) => {
      el.disabled = true;
      try { d.progress = await AgroLinkAgentAPI.post(path, { province: at, ...body }); toast(msg); } catch (err) { toast(errText(err), true); }
      if (tab === "playbook" && province === at) draw();
    };
    content.querySelectorAll("[data-pb-item]").forEach((x) => x.addEventListener("change", () => save(x, "/agent/playbook/check", { item: x.dataset.pbItem, done: x.checked }, x.checked ? "บันทึกแล้ว" : "เอาเครื่องหมายออกแล้ว")));
    const s = document.getElementById("pbStartSave");
    if (s) s.addEventListener("click", () => save(s, "/agent/playbook/start", { started_on: document.getElementById("pbStart").value }, "ตั้งวันเริ่มแผนแล้ว"));
  };
  draw();
}
