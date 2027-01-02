/**
 * ใส่ js/app-mode.js ในทุกหน้าที่ใช้ในแอปมือถือ และเขียนรายการหน้าที่ต้องเปิดนอกแอปลงใน js/app-mode.js
 *   node tools/app-pages.js          แก้ไฟล์ (รันซ้ำได้ เพิ่มหน้าใหม่แล้วรันอีกครั้ง)
 *   node tools/app-pages.js --check  ตรวจอย่างเดียว
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'frontend'); const V = '1'; const CHECK = process.argv.includes('--check');
const SKIP_DIR = new Set(['admin', 'workos', 'nextgen77', 'nextgen-thailand', 'knowledge', '_to_delete', 'assets', 'css', 'js', 'clip']);
// หน้าแนะนำบริการและบทความ ไม่ใช่หน้าทำงานของสมาชิก
const MARKETING = /^(index|member-portals|about(-video)?|advisor|agri-insurance-ecosystem|.*-article|ai-satellite-guide|auction-(intro|place)|biomass-economy|(biomass|buyer|coop|finance|gov|input-supplier|insurance|logistics|machinery|processing)-portal|business-model|carbon-module-guide|custom-fertilizer|demo-preview|(finance|marketplace|technology)-partners|for-farmers.*|guide-.*|insurance-marketplace|integrated-.*|logistics-api|market-tech|production-cycle-template|province|rap-t-.*|straw-mushroom-cooperative)$/;
const pages = []; const walk = (d, rel) => fs.readdirSync(d, { withFileTypes: true }).forEach((f) => { if (f.isDirectory()) { if (!(rel === '' && SKIP_DIR.has(f.name)) && f.name !== 'js') walk(path.join(d, f.name), `${rel}${f.name}/`); } else if (f.name.endsWith('.html')) pages.push(rel + f.name.slice(0, -5)); });
walk(ROOT, ''); const out = pages.filter((p) => MARKETING.test(p)).sort(); let changed = 0; let bad = 0;
const save = (file, was, now) => { if (was === now) return; changed += 1; if (!CHECK) fs.writeFileSync(file, now); };
for (const p of pages) {
  const file = path.join(ROOT, `${p}.html`); const was = fs.readFileSync(file, 'utf8'); const src = `${'../'.repeat(p.split('/').length - 1)}js/app-mode.js?v=${V}`; const nl = was.includes('\r\n') ? '\r\n' : '\n';
  let now = was.replace(/[ \t]*<script src="[./]*js\/app-mode\.js[^"]*"><\/script>\r?\n?/g, '');
  if (!MARKETING.test(p)) { let i = now.search(/<\/head>/i); if (i < 0) i = now.search(/<body/i); if (i < 0) i = now.search(/<style/i); if (i < 0) { console.error('ไม่พบที่ใส่:', p); bad += 1; continue; } now = `${now.slice(0, i)}<script src="${src}"></script>${nl}${now.slice(i)}`; }
  save(file, was, now);
}
const f = path.join(ROOT, 'js', 'app-mode.js'); const was = fs.readFileSync(f, 'utf8'); save(f, was, was.replace(/\/\*OUT\*\/.*?\/\*END\*\//, `/*OUT*/${JSON.stringify(out.filter((p) => !['index', 'member-portals'].includes(p)))}/*END*/`));
console.log(`${pages.length - out.length} หน้าในแอป · ${out.length} หน้าเปิดนอกแอป · ${CHECK ? 'ต้องแก้' : 'แก้แล้ว'} ${changed} ไฟล์`); if (bad || (CHECK && changed)) process.exit(1);
