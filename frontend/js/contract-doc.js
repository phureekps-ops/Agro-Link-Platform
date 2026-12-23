// วาดข้อความสัญญาแต่งตั้งตัวแทนจังหวัดจากบล็อกที่ backend แยกไว้ (lib/provincialContract.js) — ใช้ร่วมกันหน้าผู้ได้รับคัดเลือกและแอดมิน
window.AgroLinkContractDoc = (function contractDoc() {
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const runs = (r) => r.map((x) => { const t = x.miss ? `<mark class="cd-miss">${esc(x.text)}</mark>` : x.f ? `<span class="cd-fill">${esc(x.text)}</span>` : esc(x.text); return x.b ? `<strong>${t}</strong>` : t; }).join("");
  const isSign = (b) => Boolean(b && b.t === "table" && b.rows.length > 1 && b.rows[1].some((c) => c.some((x) => /ลงชื่อ/.test(x.text))));
  const table = (b) => { const sign = isSign(b); const tr = (r, tag) => `<tr>${r.map((c) => `<${tag}>${runs(c)}</${tag}>`).join("")}</tr>`;
    return `<div class="cd-scroll"><table class="${sign ? "cd-sign" : ""}"><thead>${tr(b.rows[0], "th")}</thead><tbody>${b.rows.slice(1).map((r) => tr(r, "td")).join("")}</tbody></table></div>`; };
  const html = (blocks) => { let h1 = 0; return blocks.map((b, i) => {
    if (b.t === "h1") { h1 += 1; return h1 === 1 ? `<h2 class="cd-title">${runs(b.runs)}</h2>` : `<h2 class="cd-annex">${runs(b.runs)}</h2>`; }
    if (b.t === "h2") return `<h3>${runs(b.runs)}</h3>`; if (b.t === "p") return `<p${isSign(blocks[i + 1]) || isSign(blocks[i + 2]) ? ' class="cd-keep"' : ""}>${runs(b.runs)}</p>`;
    if (b.t === "table") return table(b); return `<${b.t}>${b.items.map((i) => `<li>${runs(i)}</li>`).join("")}</${b.t}>`; }).join(""); };
  const css = document.createElement("style");
  css.textContent = `.cd { font-size:15.5px; line-height:1.85; color:#1f2a22; overflow-wrap:anywhere; } .cd-title { text-align:center; font-size:20px; line-height:1.5; margin:4px 0 14px; } .cd-annex { font-size:18px; line-height:1.5; margin:36px 0 10px; padding-top:20px; border-top:1px solid #d5ddd7; }
    .cd h3 { font-size:16px; margin:22px 0 4px; } .cd p { margin:6px 0; } .cd ul, .cd ol { margin:6px 0; padding-left:26px; } .cd li { margin:3px 0; } .cd-miss { background:#fff1c2; color:inherit; } .cd-scroll { overflow-x:auto; margin:10px 0; }
    .cd table { width:100%; border-collapse:collapse; font-size:14.5px; } .cd th, .cd td { border:1px solid #cfd8d2; padding:8px 10px; text-align:left; vertical-align:top; overflow-wrap:normal; } .cd th { background:#f3f7f4; } .cd .cd-sign th, .cd .cd-sign td { border:0; background:none; text-align:center; padding:14px 8px; }
    @media print { .cd { font-size:14px; line-height:1.7; color:#000; } .cd-annex { break-before:page; border:0; margin-top:0; padding-top:0; } .cd h3 { break-after:avoid; } .cd li, .cd tr, .cd-sign { break-inside:avoid; } .cd-scroll { overflow:visible; margin-right:1px; } .cd-keep { break-after:avoid; break-inside:avoid; } .cd .cd-sign th, .cd .cd-sign td { padding:10px 8px; } .cd-miss { background:none; } }`;
  document.head.appendChild(css);
  return { html, esc };
}());
