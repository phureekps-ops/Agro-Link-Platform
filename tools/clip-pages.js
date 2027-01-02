/**
 * หน้าแชร์ของคลิปแนะนำบริการ: frontend/clip/<id>.html ให้ Facebook LINE ฯลฯ อ่านชื่อและภาพตัวอย่างได้ แล้วพาคนเปิดไปที่คลิปในห้องอบรม
 *   node tools/clip-pages.js          เขียนไฟล์ (รันทุกครั้งที่เพิ่มหรือแก้คลิปใน js/site-header.js)
 *   node tools/clip-pages.js --check  ตรวจอย่างเดียว
 * ภาพตัวอย่าง: assets/video/share/<id>.jpg (1200x630) · ถ้าไม่มี ใช้ภาพปก posters/<id>.webp
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'frontend'); const SITE = 'https://www.agrolinkthai.com'; const CHECK = process.argv.includes('--check');
const JS = path.join(ROOT, 'js', 'site-header.js'); const src = fs.readFileSync(JS, 'utf8');
const list = /var CLIPS = (\[[\s\S]*?\n  \]);/.exec(src); if (!list) { console.error('ไม่พบรายการ CLIPS ใน js/site-header.js'); process.exit(1); }
const clips = require('vm').runInNewContext(list[1]);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
let changed = 0; let bad = 0;
const save = (file, now) => { const was = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; if (was.replace(/\r\n/g, '\n') === now.replace(/\r\n/g, '\n')) return; changed += 1; if (!CHECK) fs.writeFileSync(file, now); };
if (!CHECK) fs.mkdirSync(path.join(ROOT, 'clip'), { recursive: true });
for (const c of clips) {
  if (!/^\w+$/.test(c.id)) { console.error('ชื่อคลิปใช้ได้เฉพาะ a-z 0-9:', c.id); bad += 1; continue; }
  const jpg = fs.existsSync(path.join(ROOT, 'assets', 'video', 'share', `${c.id}.jpg`)); const poster = `/assets/video/posters/${c.id}.webp`;
  if (!jpg && !fs.existsSync(path.join(ROOT, poster))) { console.error('ไม่มีภาพปก:', c.id); bad += 1; continue; }
  const img = SITE + (jpg ? `/assets/video/share/${c.id}.jpg` : poster); const to = `/training-room.html#clip-${c.id}`; const title = esc(c.th);
  const about = `ชมคลิปแนะนำบริการ AgroLink ${Math.floor(c.sec / 60)}:${String(c.sec % 60).padStart(2, '0')} นาที ดูได้ทันที ไม่ต้องเข้าสู่ระบบ · AgroLink ทำจบครบวงจร`;
  save(path.join(ROOT, 'clip', `${c.id}.html`), `<!doctype html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | AgroLink</title>
<meta name="description" content="${about}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="AgroLink">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${SITE}/clip/${c.id}.html">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${about}">
<meta property="og:image" content="${img}">
<meta property="og:image:width" content="${jpg ? 1200 : 480}">
<meta property="og:image:height" content="${jpg ? 630 : 270}">
<meta property="og:image:alt" content="${title}">
<meta name="twitter:card" content="summary_large_image">
<script>location.replace(${JSON.stringify(to)})</script>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#102d23;color:#fff;font:17px/1.6 Tahoma,Arial,sans-serif;text-align:center}a{color:#d6f59e}img{display:block;width:min(92vw,480px);height:auto;border-radius:12px;margin:0 auto 14px}</style>
</head><body><!-- สร้างด้วย tools/clip-pages.js อย่าแก้ไฟล์นี้โดยตรง --><a href="${to}"><img src="${poster}" width="480" height="270" alt="">▶ ดูคลิป ${title}</a></body></html>
`);
}
save(JS, src.replace(/\/\*SHARE\*\/.*?\/\*END\*\//, () => `/*SHARE*/${JSON.stringify(clips.map((c) => c.id))}/*END*/`));
console.log(`${clips.length} คลิป · ${CHECK ? 'ต้องแก้' : 'แก้แล้ว'} ${changed} ไฟล์`); if (bad || (CHECK && changed)) process.exit(1);
