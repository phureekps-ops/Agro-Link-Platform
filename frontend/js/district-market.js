(()=>{
'use strict';
const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const modes={buyer:'ซื้อของสด',shop:'ร้านค้า',driver:'ผู้ขนส่ง',ceo:'CEO จังหวัด'};
const mode=Object.hasOwn(modes,params.get('mode'))?params.get('mode'):'buyer';
const tokenFor=k=>{try{return JSON.parse(localStorage.getItem('agrolink_'+k+'_session'))?.access_token}catch{return null}};
const role=['farmer','buyer','member'].includes(params.get('as'))?params.get('as'):['buyer','farmer','member'].find(tokenFor)||'buyer';
const dest=/^[0-9a-f-]{36}$/i.test(params.get('for')||'')?params.get('for'):''; // สั่งให้คนในครอบครัว (family.html)
const account={buyer:role,shop:'inputsupplier',driver:'logistics',ceo:'agent'}[mode];
const token=tokenFor(account);
const back={buyer:['สมาชิกทั่วไป','consumer.html?as='+role],shop:['จัดการร้านค้า','inputsupplier/market.html#stalls'],driver:['ขนส่งอิสระ','independent-driver.html'],ceo:['พอร์ทัล CEO','agent/dashboard.html']}[mode];
$('back').textContent=back[0];$('back').href=back[1];
const status={new:'ยังไม่ได้ตั้งตลาด',recruiting:'กำลังรับสมัคร',live:'เปิดตลาดแล้ว',paused:'พักตลาด',pending:'รอ CEO ตรวจสอบ',approved:'เข้าร่วมแล้ว',declined:'ไม่อนุมัติ / พักสิทธิ์',withdrawn:'ถอนตัวแล้ว'};
const vehicle={motorcycle:'มอเตอร์ไซค์',car:'รถเก๋ง',suv:'SUV',pickup:'รถกระบะ','6w':'6 ล้อ','10w':'10 ล้อ',trailer:'รถพ่วง'};
const categories={fresh_vegetable:'ผักสด',fresh_fruit:'ผลไม้',fresh_seafood:'อาหารทะเล',fresh_chicken:'ไก่สด',fresh_pork:'เนื้อหมู',fresh_fish:'ปลาน้ำจืด',food_egg:'ไข่',food_rice:'ข้าวและธัญพืช',food_dairy:'นมและผลิตภัณฑ์นม',food_ready:'อาหารปรุงสำเร็จ'};
const p=$('province'),d=$('district'),root=$('content');
let territories=[],offset=0,q='',category='',epoch=0;
function node(parent,tag,text='',cls=''){
  const a=document.createElement(tag);a.className=cls;a.textContent=text;parent.append(a);return a;
}
const div=(parent,cls='panel')=>node(parent,'div','',cls);
const note=(parent,t)=>node(parent,'p',t,'note');
function link(parent,text,url,main=false){
  const a=node(parent,'a',text,main?'btn primary':'btn');a.href=url;return a;
}
function error(e){
  $('message').textContent=({401:'กรุณาเข้าสู่ระบบอีกครั้ง',403:'บัญชีนี้ไม่มีสิทธิ์ในพื้นที่หรือรายการที่เลือก',409:'ข้อมูลเปลี่ยนแปลง กรุณาตรวจสอบคุณสมบัติแล้วลองใหม่'})[e.status]||'ยังโหลดข้อมูลไม่ได้ กรุณาลองอีกครั้ง';
  link($('message'),'โหลดใหม่',location.href);
}
function button(parent,text,fn,main=false){
  const b=node(parent,'button',text,main?'primary':'');b.type='button';
  b.onclick=async()=>{b.disabled=true;const t=epoch;try{await fn()}catch(e){if(epoch===t)error(e)}finally{b.disabled=false}};
  return b;
}
function badge(parent,state){node(parent,'span',status[state]||state,'flag '+(['approved','live'].includes(state)?'good':''))}
const url=(m,id='')=>'district-market.html?'+new URLSearchParams({mode:m,as:role,district:d.value,...(id?{network:id}:{}),...(dest?{for:dest}:{})});
const territory=()=>territories.find(t=>t.iso_code===p.value)?.province_code;
async function request(path,body,auth=true){
  if(auth&&(!token||tokenFor(account)!==token))throw {status:401};
  const r=await fetch(API_BASE+path,{cache:'no-store',method:body?'POST':'GET',
    headers:{...(auth?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(!r.ok)throw {status:r.status};
  return r.json();
}
const api='/district-market';
async function write(path,body){
  const n=epoch;await request(api+path,body);
  if(n===epoch)await load();
}
function menu(){
  $('roles').replaceChildren();
  for(const [m,label] of Object.entries(modes)){
    const a=link($('roles'),label,url(m,params.get('network')));
    if(mode===m)a.setAttribute('aria-current','page');
  }
}
function buyer(data){
  const top=div(root);
  const live=data.markets.filter(m=>m.state==='live');
  node(top,'h2',d.selectedOptions[0].text+' · '+p.selectedOptions[0].text);
  if(!live.length){
    note(top,data.markets.length?'กำลังรวบรวมร้านค้าและรถขนส่ง ยังไม่เปิดขาย':'ยังไม่มีตลาดเปิดในพื้นที่นี้ เลือกอำเภออื่นหรือเข้าร่วมเครือข่ายเมื่อ CEO เปิดรับสมัคร');
    link(top,'ดูสินค้าในตลาด AgroLink',token?'market.html?from=consumer&as='+role:'login.html?next=consumer');
    return;
  }
  note(top,'เครือข่าย '+live.map(m=>m.name).join(' • '));
  const form=node(top,'form','','buttons');form.id='search';
  const term=node(form,'input');term.type='search';term.placeholder='ชื่อสินค้า ร้าน หรือชื่อตลาด';term.value=q;term.maxLength=80;term.setAttribute('aria-label','ค้นหาสินค้าหรือร้านค้า');
  const cat=node(form,'select');cat.setAttribute('aria-label','หมวดสินค้า');cat.add(new Option('ของสดทุกหมวด',''));
  for(const [k,v] of Object.entries(categories))cat.add(new Option(v,k));
  cat.value=category;node(form,'button','ค้นหา','primary').type='submit';
  form.onsubmit=e=>{e.preventDefault();q=term.value.trim();category=cat.value;offset=0;load()};
  const grid=div(root,'grid');
  for(const item of data.items){
    const tile=node(grid,'article');
    node(tile,'small',item.category);
    node(tile,'h3',item.name);
    node(tile,'p',[item.branch,item.market_name,item.stall_no?'แผง '+item.stall_no:''].filter(Boolean).join(' · '));
    node(tile,'div',item.price.toLocaleString('th-TH',{maximumFractionDigits:2})+' บาท / '+item.unit,'price');
    note(tile,'ขั้นต่ำ '+item.minimum+' '+item.unit+' · ยังไม่รวมค่าส่ง');
    const order='market.html?from=consumer&as='+role+(dest?'&for='+dest:'')+'#p='+item.product_id+'/'+item.branch_id;
    link(tile,token?'เลือกจำนวนและสั่งซื้อ':'เข้าสู่ระบบเพื่อสั่งซื้อ',token?order:'login.html?next=district&district='+d.value,true);
  }
  if(!data.items.length)note(top,q||category?'ไม่พบสินค้าที่ตรงกับการค้นหา':'ยังไม่มีของสดพร้อมขายในอำเภอนี้');
  const pages=div(root,'buttons');
  if(offset)button(pages,'ย้อนกลับ',()=>{offset-=24;load()});
  if(data.more)button(pages,'ถัดไป',()=>{offset+=24;load()});
  const transport=div(root);
  node(transport,'h3','รับของที่ร้าน หรือเรียกรถแยก');
  note(transport,'ตรวจวิธีส่งในคำสั่งซื้อก่อน หากเลือกไปรับเองและให้รถไปรับแทน ให้ตกลงกับร้านและรอให้จัดของเสร็จ แล้วระบุจุดรับ ชื่อแผง และปลายทางในใบเรียกรถ');
  if(role==='member')note(transport,'หรือเลือกให้ร้านส่งตอนสั่งซื้อ ร้านแจ้งค่าส่งให้ยืนยันก่อน');
  else if(!data.delivery.length)note(transport,'ยังไม่เปิดเรียกรถในพื้นที่นี้');
  else for(const v of data.delivery)link(transport,'เรียก'+vehicle[v],token?'consumer.html?as='+role+'&tool='+v:'login.html?next=consumer');
}
function participant(data,mine){
  const box=div(root),shop=mode==='shop';
  node(box,'h2',shop?'นำร้านเข้าตลาดสด':'เข้าร่วมเครือข่ายรถรับส่งสินค้า');
  note(box,shop?'ใช้สาขาที่เปิดใช้งานและอนุญาตให้แสดงในทะเบียนร้านค้าปลีกของอำเภอนี้ เมื่อ CEO อนุมัติ ระบบจะแสดงเฉพาะอาหารสดที่เปิดขาย มีราคาทั่วไป และมีสต็อกถึงขั้นต่ำ':'ใช้รถส่วนบุคคลที่ผ่านการอนุมัติในจังหวัดหรือพื้นที่รับงานนี้ การเข้าร่วมเครือข่ายไม่เปลี่ยนสิทธิ์รับงาน ลำดับคิว หรือสถานะ GPS');
  link(box,shop?'จัดการร้านและแผงค้า':'ตรวจสถานะรถ',back[1]);
  if(!token){
    note(box,'เข้าสู่ระบบด้วยบัญชีเจ้าของเพื่อเลือก'+(shop?'สาขา':'รถ')+' แล้วกลับมาที่ลิงก์เชิญนี้');
    link(box,'เข้าสู่ระบบ','login.html?next=district&mode='+mode+'&district='+d.value+'&network='+encodeURIComponent(params.get('network')||''),true);
    link(box,shop?'สมัครสมาชิก':'สมัครผู้ขนส่ง',shop?'signup.html':'independent-driver.html');return;
  }
  if(!data.markets.length)note(box,'ยังไม่มีเครือข่ายที่เปิดรับในอำเภอนี้');
  if(!mine.options.length)note(box,shop?'ยังไม่มีสาขาที่เข้าเงื่อนไข ตรวจสอบอำเภอ การขายปลีก และการแสดงร้านในทะเบียน':'ยังไม่พบรถที่ผ่านการตรวจสำหรับพื้นที่นี้');
  for(const e of mine.entries.filter(e=>['approved','pending'].includes(e.state))){
    const r=div(box,'row');
    node(r,'b',e.name+' · '+(mine.options.find(o=>o.id===e.resource)?.name||'ตรวจสอบข้อมูลอีกครั้ง')+' ');badge(r,e.state);
    button(div(r,'buttons'),'ถอนตัว',()=>confirm('ถอนตัวจากเครือข่ายนี้หรือไม่')&&write('/leave',{id:e.id}));
  }
  for(const market of data.markets){
    const row=div(root);
    node(row,'h3',market.name+(market.id===params.get('network')?' · ผู้เชิญ':''));
    badge(row,market.state);
    for(const item of mine.options){
      const old=mine.entries.find(e=>e.market_id===market.id&&e.resource===item.id);
      if(['pending','approved'].includes(old?.state))continue;
      const r=div(row,'buttons');node(r,'b',item.name);
      if(old)badge(r,old.state);
      button(r,'ขอเข้าร่วม',()=>confirm('ยินยอมให้ '+market.name+' ตรวจชื่อผู้สมัครและ'+(shop?'ข้อมูลหน้าร้านเพื่อเผยแพร่สินค้าเมื่ออนุมัติ':'ประเภทรถและสถานะออนไลน์ในอำเภอนี้')+' ใช่หรือไม่')&&write('/join',{market:market.id,kind:mode,resource:item.id,consent:true}),true);
    }
  }
}
function manage(data){
  const box=div(root);
  const stateBody={district:d.value,province:territory()};
  const update=(state,id)=>write('/manage',{...stateBody,state,id});
  node(box,'h2','เครือข่ายของฉัน · '+d.selectedOptions[0].text);
  badge(box,data.state);
  note(box,'เริ่มรับสมัคร ส่งลิงก์ให้ร้านและผู้ขนส่ง แล้วตรวจรายชื่อก่อนเปิดขาย การพักตลาดจะซ่อนสินค้าของเครือข่ายนี้โดยไม่ยกเลิกคำสั่งซื้อเดิม');
  const controls=div(box,'buttons');
  for(const [s,label] of [['recruiting','เปิดรับสมัครอย่างเดียว'],['live','เปิดขายและรับสมัคร'],['paused','พักตลาด']]){
    if(s!==data.state&&(data.id||s==='recruiting'))button(controls,label,()=>confirm(label+' ใน'+d.selectedOptions[0].text+' ใช่หรือไม่')&&update(s),s!=='paused');
  }
  if(!data.id)return;
  if(data.state!=='paused'){
    for(const [m,label] of [['shop','เชิญร้านค้า'],['driver','เชิญผู้ขนส่ง'],['buyer','แชร์หน้าตลาด']]){
      button(controls,label,async()=>{
        const u=new URL(url(m,data.id),location.href).href;
        try{await navigator.clipboard.writeText(u);$('message').textContent='คัดลอกลิงก์แล้ว ส่งให้ผู้ที่ต้องการเชิญได้เลย'}catch{prompt('คัดลอกลิงก์',u)}
      });
    }
  }
  const total=k=>data.entries.filter(e=>e.kind===k&&e.state==='approved').length;
  const counts=div(root,'grid');
  for(const t of ['ร้านที่อนุมัติ '+total('shop'),'รถที่อนุมัติ '+total('driver')+' · ออนไลน์ '+data.entries.filter(e=>e.state==='approved'&&e.online).length,'รอตรวจ '+data.entries.filter(e=>e.state==='pending').length])node(counts,'article',t);
  const apps=div(root);node(apps,'h2','ร้านค้าและรถในเครือข่าย');
  if(!data.entries.length)note(apps,'ยังไม่มีผู้สมัครในอำเภอนี้');
  for(const e of data.entries){
    const r=div(apps,'row');node(r,'b',e.name+' ');badge(r,e.state);
    note(r,e.kind==='shop'?['ร้านค้า',e.branch,e.market_name,e.stall_no].filter(Boolean).join(' • '):[vehicle[e.wheel_class]||'รถขนส่ง',e.online?'ออนไลน์':'ยังไม่พร้อมรับงาน'].join(' • '));
    const buttons=div(r,'buttons');
    for(const [s,label] of [['approved','อนุมัติ'],['declined',e.state==='approved'?'พักสิทธิ์':'ไม่อนุมัติ']]){
      if(s!==e.state)button(buttons,label,()=>confirm(label+' '+e.name+' ใช่หรือไม่')&&update(s,e.id),s==='approved');
    }
  }
}
// ภาพรวมการซื้อของครัวเรือนในเขต (GET /district-market/homes) ยอดรวมเท่านั้น
let homes=null;
async function homeSummary(){
  const t=territory();
  if(!t)return null;
  if(homes?.t!==t)homes={t,data:await request(api+'/homes?province='+encodeURIComponent(t))};
  return homes.data;
}
function summary(h){
  if(!h?.ready)return;
  const n=x=>Number(x).toLocaleString('th-TH',{maximumFractionDigits:0});
  const box=div(root);node(box,'h2','ครัวเรือนที่สั่งอาหารในเขตของคุณ · '+p.selectedOptions[0].text);
  if(!h.open)note(box,'AgroLink ยังไม่เปิดให้ครัวเรือนสั่งด้วยเบอร์โทร ตัวเลขจะเริ่มนับเมื่อเปิดแล้ว');
  const a=h.now,b=h.before;
  const grid=div(box,'grid');
  for(const [t,v,o] of [['คำสั่งซื้อเดือนนี้',n(a.orders)+' ใบ',n(b.orders)+' ใบ'],['ครัวเรือนที่สั่ง',n(a.homes)+' ราย',n(b.homes)+' ราย'],['จ่ายเงินแล้ว',n(a.paid_homes)+' ราย',n(b.paid_homes)+' ราย'],['ยอดซื้อรวมค่าส่ง',n(a.total)+' บาท',n(b.total)+' บาท'],
    ['ค่าส่งเฉลี่ยต่อใบ',a.orders?n(a.ship/a.orders)+' บาท':'—',b.orders?n(b.ship/b.orders)+' บาท':'—'],['ส่งช้ากว่าที่นัด',n(a.late)+' ใบ',n(b.late)+' ใบ']]){
    const c=node(grid,'article');node(c,'span',t);const big=node(c,'b',v);big.style.cssText='display:block;font-size:22px;';node(c,'span','เดือนก่อน '+o,'note');
  }
  note(box,[b.homes?'ซื้อซ้ำจากเดือนก่อน '+n(a.again)+' จาก '+n(b.homes)+' ราย':'',n(h.plans.live)+' รอบส่งประจำที่ใช้อยู่'+(h.plans.stuck?' มีรอบที่สร้างคำสั่งซื้อไม่ได้ '+n(h.plans.stuck)+' แผน':''),a.dropped?'ยกเลิกหรือร้านไม่รับ '+n(a.dropped)+' ใบ':''].filter(Boolean).join(' · '));
  for(const s of h.shops){const r=div(box,'row');node(r,'b',s.name);note(r,n(s.orders)+' ใบ · '+n(s.homes)+' ครัวเรือน · '+n(s.total)+' บาท'+(s.late?' · ส่งช้า '+n(s.late)+' ใบ':''));}
  note(box,(h.alone?'':'จังหวัดนี้มี CEO หลายราย นับเฉพาะคำสั่งซื้อที่ผูกกับเขตของคุณ · ')+'แสดงยอดรวมเท่านั้น ไม่มีข้อมูลรายคน');
}
async function load(){
  const t=++epoch;
  root.replaceChildren();$('message').textContent='';menu();
  if(!d.value){
    note(div(root),'เลือกจังหวัดและอำเภอเพื่อดูข้อมูลตลาด');
    if(mode==='ceo')try{const h=await homeSummary();if(t===epoch)summary(h)}catch(e){if(t===epoch)error(e)}
    return;
  }
  history.replaceState(null,'',url(mode,params.get('network')));
  $('message').textContent='กำลังโหลด…';
  try{
    const query=new URLSearchParams({district:d.value,q,category,offset});
    if(mode==='ceo'){
      const data=await request(api+'/manage?district='+d.value+'&province='+encodeURIComponent(territory()));
      const h=await homeSummary().catch(()=>null);
      if(t!==epoch)return;
      manage(data);summary(h);
    }else{
      const [data,mine]=await Promise.all([request(api+'?'+query,null,false),mode!=='buyer'&&token?request(api+'/mine?district='+d.value+'&kind='+mode):null]);
      if(t!==epoch)return;
      if(mode==='buyer')buyer(data);else participant(data,mine);
    }
    $('message').textContent='';
  }catch(e){if(t===epoch)error(e)}
}
function districts(selected){
  d.replaceChildren(new Option('เลือกอำเภอ / เขต',''));
  for(const [id,name,prov] of TH_DISTRICTS)if(prov===p.value)d.add(new Option(name,id));
  d.disabled=!p.value;
  d.value=selected||'';offset=0;q='';category='';load();
}
async function init(){
  menu();
  if(mode!=='buyer')$('lead').textContent=mode==='ceo'?'สร้างเครือข่ายร้านค้าและรถรับส่งสินค้าในเขตของคุณ':'เลือกพื้นที่และเครือข่ายของ CEO จังหวัดที่ต้องการเข้าร่วม';
  if(mode==='ceo'){
    if(!token){link(div(root),'เข้าสู่ระบบ CEO จังหวัด','agent/index.html',true);return}
    const me=await request('/agent/me');
    territories=me.territories.filter(t=>['pilot','active'].includes(t.status));
    if(me.me.kind!=='owner'||!territories.length){note(div(root),'ต้องใช้บัญชี CEO จังหวัดที่มีเขตใช้งาน');return}
  }
  const selected=params.get('district')||'';
  p.add(new Option('เลือกจังหวัด',''));
  for(const [code,name] of [...TH_PROVINCES].sort((a,b)=>a[1].localeCompare(b[1],'th'))){
    if(mode!=='ceo'||territories.some(t=>t.iso_code===code))p.add(new Option(name,code));
  }
  p.disabled=false;p.value=selected.slice(0,5);
  if(!p.value)p.value=territories[0]?.iso_code||'';
  p.onchange=()=>districts('');
  d.onchange=()=>{offset=0;q='';category='';load()};
  districts(selected);
}
window.addEventListener('storage',()=>{if(token!==tokenFor(account))location.reload()});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
init().catch(error);
})();
