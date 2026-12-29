(()=>{
  'use strict';
  const el=id=>document.getElementById(id);
  const key='agrolink_logistics_session', endpoint='/transport-join/me/independent';
  const login='login.html?next=independent', join='driver-join.html';
  const session=()=>{try{return JSON.parse(localStorage.getItem(key))?.access_token}catch{return null}};
  const bearer=session();
  function add(parent,tag,text,cls){
    const node=document.createElement(tag);
    node.textContent=text;
    if(cls)node.className=cls;
    parent.append(node);
    return node;
  }
  const account=el('account'),actions=el('actions'),tasks=el('tasks');
  function link(label,url,cls='btn light'){add(actions,'a',label,cls).href=url}
  function action(label,run){
    const button=add(actions,'button',label);
    button.onclick=async()=>{
      button.disabled=true;el('error').textContent='';
      try{
        if(session()!==bearer)return location.reload();
        await run();
      }catch(e){
        el('error').textContent=e.status===401?'หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่':'ดำเนินการไม่ได้ กรุณาตรวจสถานะล่าสุดแล้วลองอีกครั้ง';
        if(!el('retry'))add(actions,'a','ตรวจสถานะอีกครั้ง').id='retry';
        el('retry').href='independent-driver.html';
      }finally{button.disabled=false}
    };
  }
  async function request(path,body,auth=true){
    const headers=auth?{Authorization:'Bearer '+bearer}:{};
    if(body)headers['Content-Type']='application/json';
    const r=await fetch(API_BASE+path,{headers,cache:'no-store',method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    if(!r.ok)throw {status:r.status};
    return r.json();
  }
  function cards(items,active=false){
    const grid=add(tasks,'div','','grid');
    for(const [title,desc,page] of items){
      const card=add(grid,active?'a':'div','','tile');
      if(active)card.href='logistics/dashboard.html?page='+page;
      add(card,'b',title);add(card,'small',desc);
    }
  }
  function guide(){
    add(tasks,'h2','เริ่มรับงานอย่างไร');
    cards([
      ['01  ลงทะเบียนรถ','ใช้บัญชีบุคคลเดิม กรอกทะเบียน น้ำหนักบรรทุก และข้อมูลคนขับ'],
      ['02  ส่งเอกสารให้ตรวจ','แนบเอกสารรถ ใบขับขี่ และประกัน ตรวจผลจากใบสมัคร'],
      ['03  เปิดรับงาน','เมื่อรถและพื้นที่พร้อม เลือกจังหวัด อำเภอ และรัศมีรับงาน แล้วเปิด GPS ในหน้าคนขับ']
    ]);
  }
  function dashboard(d){
    const a=d.application;
    add(account,'h3',[d.vehicle_class,d.plate].filter(Boolean).join(' · '));
    const ready=d.booking_open && d.province_enabled && !a.block;
    add(account,'p',!d.province_enabled?'จังหวัดของรถยังไม่เปิดรับงานในพื้นที่':a.block?'รถยังติดเงื่อนไขรับงาน ตรวจรายละเอียดในใบสมัคร':!ready?'ระบบยังไม่เปิดจองรถในพื้นที่':d.online?'ออนไลน์ · ตำแหน่งล่าสุดยังใช้งานได้':'ออฟไลน์ หรือรออัปเดตตำแหน่ง');
    if(d.radius)add(account,'p','รัศมี '+d.radius+' กม. · '+(d.districts.length?'เลือกไว้ '+d.districts.length+' อำเภอ':'ยังไม่ได้เจาะจงอำเภอ'));
    add(account,'p','คะแนนผู้ขนส่งย้อนหลัง 180 วัน · '+(d.rating?.total?d.rating.stars+' / 5 จาก '+d.rating.total+' รีวิว':'ยังไม่มีรีวิว'));
    if(d.driver_id)action(ready?'เปิดหน้าคนขับและตั้งพื้นที่':'เปิดหน้าคนขับ',async()=>{
      const token=localStorage.getItem('agrolink_driver_token');
      if(token && (await request(endpoint+'/current-link',{token})).valid)return location.assign('driver-work.html');
      if(!confirm('สร้างลิงก์คนขับสำหรับใช้งาน 1 วันหรือไม่ ลิงก์เดิมอาจหยุดใช้งาน'))return;
      const result=await request('/logistics/drivers/'+encodeURIComponent(d.driver_id)+'/work-link',{days:1});
      if(!result.token)throw Error();
      location.assign('driver-work.html#t='+encodeURIComponent(result.token));
    });
    add(tasks,'h2','งานขนส่งของฉัน');
    cards([
      ['งานที่เสนอถึงฉัน','ดูรายละเอียดและตอบรับงาน','job-offers'],
      ['งานขนส่ง','ติดตามงานรับและส่งสินค้า','transport-jobs'],
      ['คิวรถของฉัน','สมัครและจัดการคิวรถ','truck-queues'],
      ['แจ้งเที่ยวรถว่าง','ระบุเส้นทางและพื้นที่ว่างบนรถ','empty-legs'],
      ['หางานเที่ยวกลับ','ดูงานตามเส้นทางและตรวจประกันสินค้า','backhaul'],
      ['เสนอราคา','ดูคำขอราคาขนส่ง','rfq'],
      ['รถและเอกสาร','ข้อมูลรถและคนขับ','fleet'],
      ['ผลการให้บริการ','ติดตามผลงานขนส่ง','performance'],
      ['รายได้','ตรวจค่าเที่ยวและยอดชำระ','finance']
    ],true);
  }
  async function init(){
    const o=await request('/transport-join/options',null,false);
    const open=o.join_open && o.classes.some(v=>v.open);
    account.replaceChildren();
    const row=add(account,'div','','row');
    add(row,'h2',bearer?'บัญชีเจ้าของรถ':'สมัครเป็นผู้ขนส่ง');
    add(row,'span',open?'เปิดรับสมัครบางประเภทรถ':'ยังไม่เปิดรับสมัครรถใหม่','pill'+(open?'':' hold'));
    add(account,'p',o.booking_open && o.provinces.length?'เปิดจองรถเฉพาะพื้นที่และประเภทรถที่อนุมัติ':'ยังไม่เปิดจองรถรับส่งสินค้าในพื้นที่');
    for(const c of o.classes){
      const detail=add(el('classes'),'details','');
      add(detail,'summary',c.name+(c.code==='pickup'?' / รถคอก':'')+' · '+(c.open && open?'เปิดรับสมัคร':'ยังไม่เปิดรับสมัคร'));
      add(detail,'p',(c.required_docs||[]).map(k=>o.docs[k]||k).join(' • ')||'ตรวจสอบรายการเอกสารในใบสมัคร');
    }
    if(!bearer){
      link('เข้าสู่ระบบด้วยบัญชีเดิม',login,'btn');
      link('สมาชิกของฉัน','member.html?independent=1#open');
      link('สมัครสมาชิกทั่วไป','signup.html?consumer=1');
      if(open)link('สมัครรถใหม่สำหรับผู้ไม่มีบัญชี',join);
      else link('สมัครบัญชีขนส่งอิสระไว้ก่อน','register-provider.html?type=independent');
      return guide();
    }
    const d=await request(endpoint),a=d.application;
    if(session()!==bearer)return location.reload();
    add(account,'h3',d.name);
    if(a?.personal){
      const states={draft:'ร่างใบสมัคร',needs_fix:'ต้องแก้ไขข้อมูล',submitted:'รอตรวจสอบ',approved:'ผ่านการตรวจใบสมัคร',rejected:'ใบสมัครไม่ผ่าน'};
      add(account,'p',states[a.status]||'ตรวจสอบสถานะในใบสมัคร');
      if(a.status==='approved' && d.verified)dashboard(d);
      else {if(a.status==='approved')add(account,'p','บัญชีขนส่งยังไม่พร้อมรับงาน');guide()}
      link(['draft','needs_fix'].includes(a.status)?'กรอกใบสมัครต่อ':'ดูใบสมัครและเงื่อนไขรถ',join);
    }else if(d.eligible){
      if(open && d.join_open)action('เริ่มใบสมัครรถของฉัน',async()=>{
        if(!confirm('สร้างร่างใบสมัครผู้ขนส่งอิสระในชื่อ '+d.name+' หรือไม่'))return;
        await request(endpoint,{confirm:true});
        location.assign(join);
      });
      else add(account,'p','เมื่อเปิดรับสมัคร คุณใช้บัญชีนี้ยื่นเอกสารรถได้');
      guide();
    }else{
      add(account,'p',a?'บัญชีนี้มีใบสมัครขนส่งแบบองค์กรแล้ว':d.individual?'โปรดตรวจสอบสถานะบัญชีสมาชิกก่อนสมัครรถ':'กรุณาเลือกบัญชีบุคคลของเจ้าของรถ');
      if(a)link('ดูใบสมัครเดิม',join);
      guide();
    }
    if(d.verified)link('ระบบขนส่งทางบก','logistics/dashboard.html');
    link('สมาชิกของฉัน','member.html?k='+key+'#open');
    link('เปลี่ยนบัญชี',login);
  }
  init().catch(e=>{
    account.textContent=e.status===401?'หมดเวลาเข้าสู่ระบบ':e.status===403?'กรุณาใช้บัญชีเจ้าของรถ':'ตรวจสอบสถานะไม่ได้ในขณะนี้';
    link('เข้าสู่ระบบ',login,'btn');link('ลองใหม่','independent-driver.html');
  });
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
  window.addEventListener('storage',e=>{if(!e.key||e.key===key)location.reload()});
})();
