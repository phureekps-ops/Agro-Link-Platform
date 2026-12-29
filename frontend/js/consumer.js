(()=>{
'use strict';
const el=id=>document.getElementById(id);
const put=(id,s)=>{el(id).textContent=s};
const money=v=>Number(v).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const params=new URLSearchParams(location.search);
function session(role){
 try{return JSON.parse(localStorage.getItem('agrolink_'+role+'_session'))}catch{return null}
}
const roles=['buyer','farmer','member'];
const isMember=()=>role==='member'; // ยืนยันแค่เบอร์โทร ใช้ได้เฉพาะซื้อของเข้าบ้าน (backend lib/family.js)
const role=roles.includes(params.get('as'))?params.get('as'):roles.find(r=>session(r)?.access_token)||'buyer';
const account='agrolink_'+role+'_session', supplier=session(role)?.access_token;
const api={getSession:()=>session(role)};
const home='consumer.html?as='+role;
const target=name=>name+'.html?from=consumer&as='+role;
const truck='M2 5h12v12H2zM14 9h4l4 5v3h-8M5 19a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 19a2 2 0 1 0 4 0a2 2 0 1 0-4 0';
const tools=[
 ['ดูแลคนที่บ้าน','สั่งอาหารส่งให้พ่อแม่หรือคนในครอบครัว','family.html?as='+role,'M3 11l9-8 9 8v10H3zM12 18s-4-2.4-4-5a2 2 0 0 1 4-1 2 2 0 0 1 4 1c0 2.6-4 5-4 5'],
 ['มอเตอร์ไซค์รับ–ส่งของ','เอกสาร อาหาร หรือของชิ้นเล็ก',home+'&tool=motorcycle','M2 16a4 4 0 1 0 8 0a4 4 0 1 0-8 0M15 16a4 4 0 1 0 8 0a4 4 0 1 0-8 0M6 16l5-7h5l3 7M13 5h2l2 6M4 9h7'],
 ['รถยนต์รับ–ส่งของ','รับจากร้านหรือบ้าน ส่งถึงผู้รับ',home+'&tool=car',truck],
 ['ส่งพัสดุ','ดูค่าจัดส่งและเลือกรถตามขนาด',home+'&tool=parcel','M3 7l9-4 9 4v11l-9 4-9-4zM3 7l9 4 9-4M12 11v11M7 5l9 4'],
 ['ตลาดสดออนไลน์ประจำอำเภอ','ผัก ผลไม้ อาหารทะเล และเนื้อสด','district-market.html?as='+role,'M3 9h18l-2 11H5L3 9ZM6 9l5-6m7 6-5-6M9 13v3m6-3v3'],
 ['ซื้อสินค้าปลีก','เลือกสินค้าและสั่งซื้อ',target('market')+'#shop','M2 3h3l3 13h11l3-10H6M9 20h1m8 0h1'],
 ['ผู้ช่วยจัดซื้อ','เทียบราคา 3 ร้านในพื้นที่','#assistant','M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M15 15l6 6'],
 ['ประกาศขายด่วน','ค้นหาสินค้าจากผู้ขาย',target('urgent-sale'),'M3 9h5l12-5v16L8 15H3zM6 15l2 6h4l-2-5M8 9v6'],
 ['จองที่พัก','ค้นหาห้องพัก',target('stay'),'M3 20V5m0 11h18v4m0-4v-5H3'],
 ['เช่ารถ','เลือกจุดรับรถและวันที่',target('rent'),truck],
 ['ผู้ให้บริการขนส่งอิสระ','สมัครรับงานด้วยรถของฉัน','member.html?k='+account+'&independent=1#open',truck],
 ['ส่งคำแนะนำถึง CEO','แจ้งปัญหา เสนอบริการ และให้ดาว','/feedback.html?k='+account,'M3 4h18v13H9l-6 5zM7 9h10M7 13h6'],
 ['รายการของฉัน','คำสั่งซื้อ งานส่งของ และการจอง','#history','M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h4']
];
let ready=false;
function menu(){
el('menu').innerHTML=tools.filter(t=>!isMember()||/^(family|district-market|market)\.html|^#|^\/feedback/.test(t[2])).map(([name,note,url,path])=>`<a class="tile" href="${ready?url:"login.html?next=consumer"}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span><b>${name}</b><small>${note}</small></span>›</a>`).join('');
}
function notice(m){put('notice',m)}
function assistant(){
 for(const id of ['assistant','history']){
  el(id).hidden=!ready||location.hash!=='#'+id;
  if(!el(id).hidden)el(id).scrollIntoView();
 }
}
window.addEventListener('hashchange',assistant);
const transportApi={getSession:api.getSession};
 for(const k of ['get','post','put','del'])transportApi[k]=async(...args)=>{
  if(api.getSession()?.access_token!==supplier)throw Error('บัญชีเปลี่ยนแล้ว กรุณาโหลดใหม่');
  const [path,body]=args;
  const method=k==='del'?'DELETE':k.toUpperCase();
  const response=await fetch(API_BASE+path,{method,cache:'no-store',headers:{Authorization:'Bearer '+supplier,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const data=response.status===204?null:await response.json();
  if(!response.ok)throw Object.assign(Error(data?.error||'failed'),{status:response.status,body:data});
  return data;
 };

const call=path=>transportApi.get('/market/consumer'+path);
for(const [code,name] of TH_PROVINCES)el('province').add(new Option(name,code));
el('compareForm').oninput=()=>put('offers','');
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
if(Speech){
 el('voice').hidden=false;
 el('voice').onclick=()=>{const s=new Speech();s.lang='th-TH';s.onresult=e=>{el('term').value=e.results[0][0].transcript};s.onerror=()=>put('offers','รับเสียงไม่ได้ กรุณาพิมพ์ชื่อสินค้า');s.start()};
}
if(window.LanguageModel?.availability)LanguageModel.availability().then(state=>{
 if(state!=='available')return;
 el('ai').hidden=false;
 el('ai').onclick=async()=>{
  let model;
  try{
   if(!el('term').value.trim())return put('offers','พิมพ์หรือพูดสินค้าที่ต้องการก่อน');
   model=await LanguageModel.create();
   const name=await model.prompt('ตอบเฉพาะชื่อสินค้าเพื่อค้นหาร้าน ตัดจำนวน หน่วยและสถานที่ออกจากคำขอนี้ '+el('term').value);
   el('term').value=name.trim().slice(0,80);put('offers','ตรวจชื่อสินค้า จำนวน และหน่วยก่อนกดเปรียบเทียบ');
  }catch{put('offers','AI ไม่พร้อม กรุณาพิมพ์ชื่อสินค้าเอง');}finally{model?.destroy?.();}
 };
}).catch(()=>{});
el('compareForm').onsubmit=async e=>{
 e.preventDefault();
 const btn=e.target.querySelector('button');btn.disabled=true;
 const unit=el('unit').value.trim(),qty=el('qty').value;
 const params=new URLSearchParams({q:el('term').value.trim(),qty,unit,province:el('province').value});
 put('offers','กำลังเปรียบเทียบราคา…');
 try{
  const {items}=await call('/compare?'+params);
  if(params.get('q')!==el('term').value.trim()||qty!==el('qty').value||unit!==el('unit').value.trim()||params.get('province')!==el('province').value)return;
  put('offers',items.length?'ราคาไม่รวมค่าจัดส่ง · '+qty+' '+unit:'ไม่พบสินค้าพร้อมขายตามเงื่อนไข ลองตรวจชื่อและหน่วย หรือเลือกทุกจังหวัด');
  for(const r of items){
   const row=document.createElement('article');row.className='line';
   const item=document.createElement('div'),name=document.createElement('strong'),desc=document.createElement('span');
   name.textContent=r.name+' · '+money(r.total)+' บาท';
   desc.className='muted';desc.textContent=r.seller+' · '+r.branch_name+' · '+r.province+' · '+money(r.unit_price)+' บาท/'+unit;
   item.append(name,desc);
   const link=document.createElement('a');link.className='action';link.textContent='ดูสินค้าและสั่งซื้อ';
   link.href=target('market')+'#p='+r.product_id+'/'+r.branch_id;
   row.append(item,link);el('offers').append(row);
  }
 }catch{put('offers','ค้นหาไม่ได้ โปรดตรวจชื่อสินค้า จำนวนและหน่วย แล้วลองใหม่');}finally{btn.disabled=false;}
};

async function start(){
 menu();
 const other=roles.find(r=>r!==role&&session(r)?.access_token);
 if(other){
  el('switch').hidden=false;el('switch').href='consumer.html?as='+other;
  put('switch',{buyer:'ใช้บัญชีผู้ซื้อ',farmer:'ใช้บัญชีเกษตรกร',member:'ใช้บัญชีสมาชิกทั่วไป'}[other]);
 }
 if(!supplier){el('guest').hidden=false;put('state','ลงชื่อเข้าใช้เพื่อเลือกบริการ');return}
 el('exit').hidden=false;
 el('exit').onclick=()=>{
  for(const k of Object.keys(localStorage)){
   if(/^agrolink_.*_session$/.test(k)){
    try{if(JSON.parse(localStorage[k])?.access_token===supplier)localStorage.removeItem(k)}catch{}
   }
  }
  location.replace('login.html');
 };
 put('state','กำลังตรวจสอบบัญชี…');
 try{
  const data=await transportApi.get('/market/status');
  put('welcome',data.buyer.name||'สมาชิกทั่วไป');
  put('state','คำสั่งซื้อ '+data.orders+' รายการ · รอดำเนินการ '+data.todo+' รายการ');
 }catch(e){
  put('state',e.body?.error==='family_closed'?'ยังไม่เปิดให้ซื้อด้วยบัญชีที่ยืนยันแค่เบอร์โทร':e.status===403?'กรุณาตรวจสอบสิทธิ์และสถานะการอนุมัติบัญชี':'เปิดบัญชีไม่ได้ กรุณาเข้าสู่ระบบอีกครั้ง');
  el('guest').hidden=false;return;
 }
 ready=true;menu();
 for(const [title,url] of [['คำสั่งซื้อ',target('market')+'#orders'],['งานส่งของ',home+'&tool=jobs'],['ที่พัก',target('stay')+'#bookings'],['รถเช่า',target('rent')+'#bookings']].filter(x=>!isMember()||x[1].startsWith('market.html'))){
  const a=document.createElement('a');a.className='action';a.href=url;a.textContent=title;el('links').append(a);
 }
 const tool=params.get('tool');
 if(isMember()||!['car','motorcycle','parcel','jobs'].includes(tool)){assistant();return}
 el('home').hidden=true;el('delivery').hidden=false;el('return').href=home;
 if(tool==='jobs')el('hint').hidden=true;
 for(const name of ['transport-file','local-delivery']){
  await new Promise((ok,no)=>{const s=document.createElement('script');s.onload=ok;s.onerror=no;s.src='js/'+name+'.js?v=window1';document.body.append(s)});
 }
 const toast=(message,bad)=>{const t=el('toast');t.textContent=message;t.className='toast show'+(bad?' error':'');clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.className='toast',4000)};
 AgroLinkLocalDelivery.mount(el('transport'),{api:transportApi,toast,trackPage:'transport-track.html',account,
   vehicle:['car','motorcycle'].includes(tool)?tool:null,cargo:tool==='parcel'?'parcel':'goods',jobsOnly:tool==='jobs'});
}
start().catch(()=>notice('โหลดบริการไม่ได้ กรุณาลองใหม่'));
})();
