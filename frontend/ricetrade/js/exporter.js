(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const key = 'agrolink_ricetrade_session';
  const read = k => { try { return JSON.parse(localStorage.getItem(k)||'null')?.access_token; } catch { return null; } };
  const token = read(key);
  const current = () => {
    if (read(key) === token) return true;
    location.reload();
    return false;
  };
  const api = AgroLinkRiceAPI;
  let selected = ExportPortal.product;
  let ready = false;
  let orgName = '';
  const url = task => {
    const params = new URLSearchParams(ready ? {via:'exporter'} : {next:'exporter'});
    if (task) params.set('task',task);
    if (selected) params.set('product',selected);
    return (ready ? 'dashboard.html?' : '../login.html?') + params;
  };
  const order = document.createElement('a');
  order.textContent='เปิดรับซื้อ';
  order.dataset.task='order';
  const prices = document.createElement('a');
  prices.textContent='ดูราคา';
  prices.dataset.task='prices';
  $('info').append(order,prices);
  const tasks = document.querySelectorAll('[data-task]');
  const buttons = document.querySelectorAll('[data-product]');
  function draw() {
    const beans = ['beans','mung','redbean'].includes(selected);
    $('beanTypes').hidden = !beans;
    for (const b of buttons) {
      const parent = b.dataset.product === 'beans';
      if (parent) b.setAttribute('aria-expanded',String(beans));
      b.setAttribute('aria-pressed',String(parent ? beans : b.dataset.product===selected));
    }
    for (const a of tasks) a.href=url(a.dataset.task);
    $('enter').href=url(ready?'overview':'');
    order.hidden=prices.hidden=!selected || selected==='beans';
    $('info').hidden=(!selected || selected==='beans') && !$('status').textContent;
    const label=ExportPortal.products.get(selected)?.label;
    order.textContent=label?'เปิดรับซื้อ'+label:'เปิดรับซื้อ';
    $('signup').href='../register-provider.html?type=Buyer&factory=exporter'+(selected?'&product='+selected:'');
  }
  function update(message) { $('status').textContent=message; draw(); }
  for (const b of buttons) b.onclick=()=>{
    if (b.dataset.product==='beans') selected=$('beanTypes').hidden?'beans':'';
    else selected=selected===b.dataset.product?(['mung','redbean'].includes(selected)?'beans':''):b.dataset.product;
    const q=new URLSearchParams();
    if(selected) q.set('product',selected);
    history.replaceState(null,'','index.html'+(selected?'?'+q:''));
    draw();
  };
  for (const a of tasks) a.onclick=event=>{
    if (!current()) { event.preventDefault(); return; }
    if (token && !ready && $('signout').hidden===false) {
      event.preventDefault();
      $('info').scrollIntoView({block:'center'});
    }
  };
  $('signout').onclick=()=>{
    for(const k of [key,'agrolink_buyer_session']) if(read(k)===token) localStorage.removeItem(k);
    location.replace('index.html');
  };
  $('request').onclick=async()=>{
    if(!current() || !confirm('ขอเพิ่มบทบาทผู้รับซื้อให้ '+orgName+' หรือไม่')) return;
    $('request').disabled=true;
    try {
      await api.post('/organization/roles',{role_type:'Buyer'});
      $('request').hidden=true;
      update('ส่งคำขอแล้ว เมื่อได้รับอนุมัติให้เปิดหน้านี้อีกครั้ง');
    } catch { update('ส่งคำขอไม่สำเร็จ กรุณาตรวจสถานะอีกครั้ง'); }
    finally { $('request').disabled=false; }
  };
  async function load() {
    draw();
    if (!token) return;
    try {
      const org=await api.get('/organization/roles');
      if(!current()) return;
      orgName=org.org_name;
      const verified=org.entity_kyb_status==='Verified';
      const buyer=org.roles.find(r=>r.role_type==='Buyer');
      ready=verified && buyer?.status==='Verified';
      $('signup').hidden=true;
      $('signout').hidden=false;
      if(ready) {
        $('enter').textContent='เข้าหน้าทำงาน';
        update(orgName);
        if (ExportPortal.task && new URLSearchParams(location.search).get('resume')==='1') location.replace(url(ExportPortal.task));
      } else {
        $('enter').textContent='เปลี่ยนบัญชี';
        $('request').hidden=!(verified && org.requestable_roles.some(r=>r.role_type==='Buyer'));
        update(orgName+' · '+(!verified?'รอตรวจสอบองค์กร':buyer?.status==='Rejected'?'บทบาทผู้รับซื้อไม่ผ่านการอนุมัติ':buyer?'อยู่ระหว่างตรวจสอบบทบาทผู้รับซื้อ':'ต้องเพิ่มบทบาทผู้รับซื้อเพื่อใช้เมนูนี้'));
      }
    } catch { update('กรุณาเข้าสู่ระบบด้วยบัญชีองค์กรผู้ซื้อ หรือใช้ทางเข้าทีมงานด้านล่าง'); }
  }
  window.addEventListener('pageshow',e=>{ if(e.persisted)location.reload(); });
  window.addEventListener('storage',e=>{ if(!e.key||e.key===key)location.reload(); });
  load();
})();