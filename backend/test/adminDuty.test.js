/* สิทธิ์ผู้ดูแลตามหน้าที่ (lib/adminDuty.js) — ไม่ใช้ฐานข้อมูล */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const D = require('../src/lib/adminDuty');

test('ทุกเส้นทาง /admin และ /auth/admin ที่ลงทะเบียนจริงมีหน้าที่กำกับ', () => {
  // อ่านเส้นทางจากเซิร์ฟเวอร์จริง: ดักการลงทะเบียนของ express แล้วโหลด server.js โดยไม่เปิดพอร์ต
  const code = `
    const RP = require('router').prototype; const recs = new Map(); const add = (o, x) => { if (!recs.has(o)) recs.set(o, []); recs.get(o).push(x); };
    const use = RP.use; RP.use = function (p, ...a) { const list = typeof p === 'function' ? [''] : [p].flat(); const hs = (typeof p === 'function' ? [p, ...a] : a).flat(9); for (const x of list) for (const h of hs) add(this, [x, h]); return use.call(this, p, ...a); };
    for (const m of ['get', 'post', 'put', 'patch', 'delete']) { const o = RP[m]; RP[m] = function (p, ...a) { if (a.length) for (const x of [p].flat()) add(this, [x, m.toUpperCase()]); return o.call(this, p, ...a); }; }
    require('http').Server.prototype.listen = function () { return this; }; require(${JSON.stringify(path.join(__dirname, '..', 'src', 'server.js'))});
    let root = null; for (const o of recs.keys()) if (recs.get(o).filter(([, h]) => typeof h === 'function' && recs.has(h)).length > 40) root = o;
    const out = []; (function walk(o, pre) { for (const [p, h] of recs.get(o) || []) { if (typeof h === 'string') out.push(h + ' ' + pre + p); else if (recs.has(h)) walk(h, pre + (p === '/' ? '' : p)); } })(root, '');
    process.stdout.write('ROUTES' + JSON.stringify(out), () => process.exit(0));`;
  const r = spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'test', JWT_SECRET: 'x', RUN_SCHEDULED_JOBS: 'false' }, encoding: 'utf8', maxBuffer: 1e7 });
  const all = JSON.parse(r.stdout.split('ROUTES')[1]); const routes = all.filter((x) => / \/(admin|auth\/admin)\//.test(x));
  assert.ok(routes.length > 400, `พบเส้นทางผู้ดูแล ${routes.length}`);
  // เข้าสู่ระบบ/ตั้งบัญชีแรก: ยังไม่มีผู้ดูแล จึงไม่ผ่านการตรวจหน้าที่
  const open = /^\S+ \/auth\/admin\/(status|bootstrap|enroll|login|mfa)$/;
  assert.deepEqual(routes.filter((x) => !open.test(x) && !D.ruleOf(x.split(' ')[1])), []);
  // ดูอย่างเดียว: แก้อะไรไม่ได้เลย นอกจากรหัสผ่านของตน
  assert.deepEqual(routes.filter((x) => { const [m, p] = x.split(' '); return m !== 'GET' && !open.test(x) && D.allowed(['viewer'], m, p); }), ['POST /auth/admin/password']);
});

test('หน้าที่ → เส้นทาง', () => {
  const ok = (d, m, p) => D.allowed(d, m, p);
  assert.ok(ok(['owner'], 'POST', '/auth/admin/accounts') && ok(['owner'], 'POST', '/admin/anything-new'));
  assert.ok(!ok(['members', 'finance', 'market', 'transport', 'field', 'privacy'], 'POST', '/auth/admin/accounts'));
  assert.ok(!ok(['members'], 'POST', '/admin/anything-new') && !ok(['viewer'], 'GET', '/admin/anything-new'));
  assert.ok(ok(['finance'], 'POST', '/admin/provincial/statements/x/approve') && !ok(['members'], 'POST', '/admin/provincial/statements/x/approve'));
  assert.ok(ok(['members'], 'POST', '/admin/provincial/territories') && !ok(['finance'], 'POST', '/admin/provincial/territories') && ok(['finance'], 'GET', '/admin/provincial/agents'));
  assert.ok(!ok(['viewer'], 'GET', '/admin/members') && !ok(['viewer'], 'GET', '/admin/farmers?x=1') && ok(['viewer'], 'GET', '/admin/seller-fees/charges') && ok(['viewer'], 'GET', '/admin/national-command'));
  assert.ok(ok(['privacy'], 'POST', '/admin/data-exports/requests/1/decision') && !ok(['members'], 'POST', '/admin/data-exports/requests/1/decision') && ok(['members'], 'POST', '/admin/data-exports'));
  assert.ok(!ok(['viewer'], 'GET', '/storage/abc') && ok(['transport'], 'GET', '/storage/abc') && ok(['viewer'], 'GET', '/provinces'));
  // เขียนเส้นทางแบบอื่นเลี่ยงไม่ได้
  assert.ok(!ok(['viewer'], 'GET', '/ADMIN/Members') && !ok(['viewer'], 'GET', '//admin//members/') && !ok(['viewer'], 'GET', '/admin/membersx') && !ok([], 'GET', '/admin/members'));
  assert.equal(D.allowed(null, 'GET', '/admin/dashboard'), false);
});

test('บันทึกการเปิดดูข้อมูลส่วนบุคคล และค่าหน้าที่จากฟอร์ม', () => {
  assert.ok(D.personalRead('GET', '/admin/members/123') && D.personalRead('GET', '/admin/farmers') && D.personalRead('GET', '/storage/x'));
  assert.ok(!D.personalRead('GET', '/admin/member-queue/summary') && !D.personalRead('GET', '/admin/dashboard') && !D.personalRead('POST', '/admin/members'));
  assert.deepEqual([D.parse(['finance', 'members']), D.parse(['owner', 'viewer']), D.parse([]), D.parse(['root']), D.parse('owner')], [['members', 'finance'], ['owner'], null, null, null]);
});
