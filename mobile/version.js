/** ใส่เลขรุ่นในข้อความที่แอปบอกหน้าเว็บ (AgroLinkApp/x.y.z): node version.js 1.0.1 */
const fs = require('fs');

const v = String(process.argv[2] || '');
if (!/^\d+\.\d+\.\d+$/.test(v)) { console.error('เลขรุ่นต้องเป็นรูปแบบ 1.0.0'); process.exit(1); }
const f = require('path').join(__dirname, 'capacitor.config.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.appendUserAgent = `AgroLinkApp/${v}`; fs.writeFileSync(f, `${JSON.stringify(c, null, 2)}\n`); console.log(c.appendUserAgent);
