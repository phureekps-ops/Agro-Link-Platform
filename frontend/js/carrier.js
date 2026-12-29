(() => {
'use strict';
const mode=document.body.dataset.mode;
const [kind,code,place,options]={
 rail:['รถไฟ','เลขขบวน','สถานี',['ton','wagon','20ft','40ft']],
 ocean:['สายการเดินเรือ','ชื่อเรือและเที่ยวเรือ','ท่าเรือ',['20ft','40ft','ton']],
 air:['สายการบิน','เที่ยวบิน','สนามบิน',['kg']]
}[mode];
const units={ton:'ตัน',kg:'กก.',wagon:'แคร่','20ft':'ตู้ 20 ฟุต','40ft':'ตู้ 40 ฟุต'};
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n).toLocaleString('th-TH',{maximumFractionDigits:2});
const date=s=>new Date(s).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
const inbox=new URLSearchParams(location.search).get('from')==='shipping';
const key=inbox?'agrolink_shipping_session':'agrolink_carrier_session';
const login='login.html?next='+(inbox?'shipping':mode);
function token(){try{return JSON.parse(localStorage.getItem(key))?.access_token;}catch{return null;}}
const auth=token();
if(!auth){ if(inbox){$('entry').querySelector('a').href=login;$('entry').querySelector('a').textContent='เข้าสู่ระบบชิปปิ้ง';}return;}
const errors={agent:'ชิปปิ้งยังไม่เปิดรับงานในเส้นทางนี้ กรุณาโหลดรายการใหม่',kyb:'องค์กรยังไม่ผ่านการตรวจสอบ เมื่อส่วนกลางอนุมัติแล้วจึงจองระวางหรือสมัครเป็นผู้ให้บริการได้',owner:'กรุณาใช้บัญชีเจ้าขององค์กร',dates:'ตรวจวันเวลาออกและถึงปลายทางอีกครั้ง',approval:'ต้องได้รับอนุมัติสำหรับพอร์ทัลนี้ก่อน',invalid:'กรุณาตรวจข้อมูล จำนวน และราคา',duplicate:'มีรายการนี้อยู่แล้ว โปรดตรวจสอบรายการเดิม',changed:'สถานะเปลี่ยนแล้ว กรุณาโหลดใหม่',closed:'เที่ยวนี้ปิดรับจองแล้ว',full:'พื้นที่ว่างไม่เพียงพอ กรุณาตรวจจำนวนอีกครั้ง'};
async function api(path='',body){
 if(auth!==token()){location.reload();throw Error('บัญชีเปลี่ยนแปลง');}
 const res=await fetch(API_BASE+'/api/v1/carriers/'+mode+path,{method:body?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+auth,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});
 if(res.status===401){if(auth===token())localStorage.removeItem(key);location.replace(login);throw Error('กรุณาเข้าสู่ระบบใหม่');}
 const data=await res.json();
 if(!res.ok)throw Error(errors[data.error]||'ระบบยังไม่พร้อม กรุณาลองอีกครั้ง');
 return data;
}
const pane=$('workspace');
let data,tab=inbox?'assigned':'find',busy=false;
$('entry').hidden=true;
$('account').textContent='ออกจากพอร์ทัล';
$('account').href=mode+'.html';
$('account').onclick=()=>{if(auth===token())localStorage.removeItem(key);};
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
window.addEventListener('storage',e=>{if(e.key===key||!e.key) location.reload();});
const msg=t=>{$('notice').textContent=t;};
const field=(name,label,type='text',attr='')=>`<label>${label}<input required name="${name}" type="${type}" ${attr}></label>`;
const count=max=>'min="1" step="1" max="'+max+'"';
const empty=t=>'<p class="empty">'+t+'</p>';
const btn=(action,id,label)=>`<button data-action="${action}" data-id="${esc(id)}">${label}</button>`;
function publish(){
 const p=data.profile;
 if(!p)return `<h2>สมัครเป็นผู้ให้บริการ${kind}</h2><p>ระบุเลขอ้างอิงใบอนุญาตหรือทะเบียนผู้ประกอบการขององค์กร เพื่อให้ส่วนกลางตรวจสอบสิทธิ์สำหรับ${kind}โดยเฉพาะ</p><form data-path="/apply">${field('reference','เลขอ้างอิงเอกสาร','text','minlength="3" maxlength="140"')}<button>ส่งคำขออนุมัติ</button></form>`;
 if(p.state!=='approved')return empty(p.state==='pending'?'รอส่วนกลางตรวจสอบคำขอผู้ให้บริการ'+kind:'ระงับการประกาศเที่ยวชั่วคราว กรุณาติดต่อส่วนกลาง');
 return `<h2>ประกาศเที่ยวขนส่ง</h2><p>ใช้เวลาประเทศไทย (UTC+7) รวมถึงปลายทางต่างประเทศ</p>
 <form data-path="/trips">${field('code',code,'text','maxlength="60"')}${field('origin',place+'ต้นทาง','text','maxlength="100"')}${field('destination',place+'ปลายทาง','text','maxlength="100"')}
 ${field('origin_country','ประเทศต้นทาง (รหัส 2 ตัว เช่น TH)','text','pattern="[A-Za-z]{2}" maxlength="2"')}${field('dest_country','ประเทศปลายทาง (เช่น CN)','text','pattern="[A-Za-z]{2}" maxlength="2"')}
 ${field('departure','เวลาออก','datetime-local')}${field('arrival','เวลาถึง','datetime-local')}
 <label>หน่วยระวาง<select name="unit">${options.map(u=>'<option value="'+u+'">'+units[u]+'</option>').join('')}</select></label>
 ${field('capacity','จำนวนที่เปิดจอง','number',count(10000000))}${field('price','ค่าระวาง (บาทต่อหน่วย)','number','min="0.01" max="999999999.99" step="0.01"')}<button>เผยแพร่เที่ยว</button></form>
 <h2>เที่ยวขององค์กร</h2>${data.trips.filter(t=>t.mine).map(row).join('')||empty('ยังไม่มีเที่ยวที่ประกาศ')}`;
}
function row(t){
 const ended=Date.parse(t.departure)<=Date.now();
 const agents=data.agents.filter(a=>a.org_id!==t.org_id&&a.origin_country===t.origin_country&&a.dest_country===t.dest_country);
 const existing=data.requests.find(r=>!r.incoming&&!r.assigned&&r.trip_id===t.id&&['delegated','pending','confirmed'].includes(r.state));
 const action=t.closed?'ปิดรับจองแล้ว':ended?'ออกเดินทางแล้ว':t.mine?btn('close',t.id,'ปิดรับจอง'):existing?'ส่งคำขอแล้ว':!t.available?'เต็ม':`<details><summary>ขอจองระวาง</summary><form data-path="/request"><input type="hidden" name="trip" value="${esc(t.id)}">${field('cargo','สินค้า','text','maxlength="160"')}${field('qty','จำนวน ('+units[t.unit]+')','number',count(t.available))}<label>วิธีจอง<select required name="agent"><option value="">เลือกวิธีจอง</option><option value="direct">จองเองกับผู้ให้บริการ</option>${agents.map(a=>'<option value="'+esc(a.org_id)+'">ให้ชิปปิ้งจัดการ · '+esc(a.org_name)+'</option>').join('')}</select></label><button>ดำเนินการ</button><small>${agents.length?'ค่าบริการชิปปิ้งต้องตกลงแยกต่างหาก':'เส้นทางนี้ยังไม่มีชิปปิ้งที่เปิดรับงานสำหรับบัญชีนี้'}</small></form></details>`;
 return `<article><b>${esc(t.origin)} (${esc(t.origin_country)}) → ${esc(t.destination)} (${esc(t.dest_country)})</b><p>${esc(t.org_name)} · ${esc(t.code)}</p><p>ออก ${date(t.departure)} · ถึง ${date(t.arrival)}</p><p>ว่าง ${fmt(t.available)} จาก ${fmt(t.capacity)} ${units[t.unit]} · ${fmt(t.price)} บาท/${units[t.unit]}</p>${action}</article>`;
}
function find(){
 return '<h2>ค้นหาเที่ยวขนส่ง</h2><p>เวลาไทย · คำขอจองจะหักพื้นที่เมื่อผู้ให้บริการยืนยัน</p><form id="filter">'+['ต้นทาง','ปลายทาง'].map((s,i)=>'<label>'+place+s+'<input type="search" name="'+(i?'destination':'origin')+'"></label>').join('')+'<label>วันออกเดินทาง<input type="date" name="day"></label></form><div id="results"></div>';
}
function filter(){
 const f=Object.fromEntries(new FormData($('filter')));
 const list=data.trips.filter(t=>!t.mine&&['origin','destination'].every(k=>t[k].toLowerCase().includes(f[k].trim().toLowerCase()))&&(!f.day||new Date(Date.parse(t.departure)+25200000).toISOString().slice(0,10)===f.day)).reverse();
 $('results').innerHTML=list.map(row).join('')||empty('ไม่พบเที่ยวที่เปิดจองตามเงื่อนไข');
}
function requests(incoming,assigned=false){
 return '<h2>'+(assigned?'งานที่ผู้ส่งมอบหมาย':incoming?'คำขอจากลูกค้า':'การจองของฉัน')+'</h2>'+ (data.requests.filter(r=>r.incoming===incoming && !!r.assigned===assigned).map(r=>{
 const expired=Date.parse(r.departure)<=Date.now();
 const state={delegated:expired?'เลยเวลาเดินทาง':'รอชิปปิ้งดำเนินการ',pending:expired?'เลยเวลาเดินทาง':'รอผู้ให้บริการยืนยัน',confirmed:'ยืนยันแล้ว',declined:'ปฏิเสธแล้ว',cancelled:'ถอนคำขอแล้ว'}[r.state];
 const actions=expired?'':assigned?(r.state==='delegated'?btn('pending',r.id,'ส่งจองแทนผู้ส่ง')+btn('declined',r.id,'ปฏิเสธงาน'):''):!['pending','delegated'].includes(r.state)?'':incoming?((r.active&&!r.closed?btn('confirmed',r.id,'ยืนยันจอง'):'')+btn('declined',r.id,'ปฏิเสธ')):btn('cancelled',r.id,'ถอนคำขอ');
 return `<article><b>${esc(r.code)} · ${esc(r.origin)} → ${esc(r.destination)}</b><p>${esc(r.org_name)} · ${date(r.departure)} (ไทย)</p><p>${assigned?"ผู้ขนส่ง "+esc(r.carrier)+" · ":""}${r.broker?"ชิปปิ้ง "+esc(r.broker):"จองเอง"}</p><p>${esc(r.cargo)} · ${fmt(r.qty)} ${units[r.unit]} × ${fmt(r.price)} บาท · ${state}</p>${actions}</article>`;
 }).join('')||empty('ยังไม่มีรายการ'));
}
function render(){
 const tabs={find:'ค้นหาเที่ยว',mine:'การจองของฉัน',publish:data.profile?.state==='approved'?'จัดการเที่ยว':'สมัคร / สถานะผู้ให้บริการ'};
 if(inbox||data.requests.some(r=>r.assigned))tabs.assigned='งานชิปปิ้งที่ได้รับ';
 if(data.profile)tabs.inbox='คำขอจากลูกค้า';
 if(!tabs[tab])tab='find';
 pane.innerHTML=`<div class="bar"><b>${esc(data.name)}</b><button data-refresh>โหลดใหม่</button></div><div class="tabs">${Object.entries(tabs).map(([id,label])=>`<button data-tab="${id}" aria-pressed="${id===tab}">${label}</button>`).join('')}</div><section>${tab==='publish'?publish():tab==='find'?find():requests(tab==='inbox',tab==='assigned')}</section>`;
 if(tab==='find'){filter();$('filter').oninput=filter;}
}
async function run(path,body,next){
 if(busy)return;
 busy=true; msg('กำลังดำเนินการ…');pane.inert=true;
 let saved=false;
 try{
  if(path){await api(path,body);saved=true;}
  data=await api();if(next)tab=next;render();msg(saved?'บันทึกแล้ว':'');
 }catch(e){
  msg(saved?'บันทึกแล้ว กรุณาโหลดรายการใหม่':errors[e.message]||e.message);
  if(!data||saved)pane.innerHTML='<button data-refresh>โหลดใหม่</button>';
 }finally{busy=false;pane.inert=false;}
}
pane.onsubmit=e=>{
 e.preventDefault();
 const path=e.target.dataset.path;if(!path)return;
 const body=Object.fromEntries(new FormData(e.target));
 if(path==='/trips'){
  body.capacity=Number(body.capacity);body.origin_country=body.origin_country.toUpperCase();body.dest_country=body.dest_country.toUpperCase();
  for(const k of ['departure','arrival'])body[k]+='+07:00';
  if(!confirm('ยืนยันเผยแพร่เที่ยวและค่าระวางให้สมาชิกองค์กรเห็นหรือไม่'))return;
 }
 if(path==='/request'){
  body.qty=Number(body.qty);
  const t=data.trips.find(x=>x.id===body.trip);
  const via=body.agent!=='direct';
  const method=via?'มอบหมายให้ '+e.target.elements.agent.selectedOptions[0].textContent+' จองแทน โดยแชร์ข้อมูลสินค้าและองค์กร ค่าบริการชิปปิ้งแยกต่างหาก':'จองเองกับ '+t.org_name;
  if(!via)delete body.agent;
  if(!confirm(method+' · ส่งคำขอจอง '+body.qty+' '+units[t.unit]+' ค่าระวางรวม '+fmt(body.qty*t.price)+' บาท รอผู้ให้บริการยืนยันหรือไม่'))return;
 }
 run(path,body,path==='/request'?'mine':null);
};
pane.onclick=e=>{
 const b=e.target.closest('button');if(!b||busy)return;
 const {action,id,tab:dest}=b.dataset;
 if(dest){tab=dest;msg('');render();return;}
 if(b.hasAttribute('data-refresh')){run();return;}
 if(action==='close'){
  if(confirm('ปิดรับจองและปฏิเสธคำขอที่รออยู่ทั้งหมดหรือไม่ การจองที่ยืนยันแล้วจะคงอยู่'))run('/close',{trip:id});
 }else if(action&&confirm('ยืนยันการดำเนินการ “'+b.textContent+'” หรือไม่'))run('/decision',{id,state:action});
};
run();
})();
