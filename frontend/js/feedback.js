(()=>{
'use strict';
const names={issue:'แจ้งปัญหาการใช้งาน',service:'แนะนำบริการใหม่',suggestion:'ข้อเสนอแนะ',praise:'คำชมเชย',rating:'ให้ดาว',consult:'ขอคำปรึกษา',meeting:'ขอหารือ',other:'อื่น ๆ'};
const states={new:'รอรับเรื่อง',working:'กำลังดำเนินการ',answered:'ตอบแล้ว',closed:'ปิดเรื่อง'};
const roles={member:'สมาชิก',ceo:'CEO จังหวัด',hq:'ส่วนกลาง'};
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const prov=Object.fromEntries(TH_PROVINCES);
const when=d=>new Date(d).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
const options=obj=>Object.entries(obj).map(([k,v])=>`<option value="${esc(k)}">${esc(v)}</option>`).join('');
const filter=(key,label,obj)=>`<label>${label}<select id="${key}"><option value="">ทั้งหมด</option>${options(obj)}</select></label>`;
const human=e=>({recipient_changed:'ผู้รับเปลี่ยนแปลง กรุณาโหลดรายชื่อใหม่',stale:'มีข้อความใหม่ กรุณาโหลดเรื่องอีกครั้งก่อนตอบ',invalid_rating:'กรุณาเลือก 1–5 ดาว',invalid_input:'กรุณาตรวจสอบข้อความและผู้รับ',forbidden:'บัญชีนี้ไม่มีสิทธิ์เปิดกล่องข้อความ',agent_permission_denied:'เฉพาะเจ้าของบัญชี CEO จังหวัด'}[e.body?.error]||'ไม่สามารถทำรายการได้ โปรดตรวจสอบการเข้าสู่ระบบแล้วลองใหม่');
window.AgroFeedback=async(root,mode,api)=>{
 const member=mode==='member',ceo=mode==='ceo',hq=mode==='hq';
 const endpoint=hq?'/workos/feedback':'/membership/feedback/'+mode;
 const el=id=>root.querySelector('#'+id);
 const val=id=>el(id).value;
 root.className='fb';
 root.innerHTML=`<div class="alert" role="alert" id="err"></div>
 <div class="hero"><div class="row"><h1>${member?'ส่งคำแนะนำถึง CEO':ceo?'เสียงสมาชิกและการติดต่อส่วนกลาง':'เสียงสมาชิกและ CEO จังหวัด'}</h1><button id="reload">โหลดใหม่</button></div>
 <small id="account">กำลังโหลด…</small><div id="totals"></div></div>
 <div id="panel"></div>
 <section id="inbox" hidden><h2>${member?'เรื่องที่ฉันส่ง':'กล่องข้อความ'}</h2>
 <div class="grid">${member?'':filter('channel','ช่องทาง',{member:'จากสมาชิก',consult:'CEO ติดต่อส่วนกลาง'})}
 ${hq?filter('memberGroup','กลุ่มสมาชิก',{}):''}
 ${filter('status','สถานะ',states)}${filter('kind','ประเภท',names)}${filter('region','จังหวัด',prov)}
 <label>ค้นหา<input id="search" placeholder="หัวข้อหรือชื่อผู้ส่ง"></label></div>
 <div id="result"></div></section>`;
 let data,version=0;
 const err=t=>{el('err').textContent=t};
 function render(){
  const rows=data.threads.filter(t=>(!hq||!val('memberGroup')||t.groups?.includes(val('memberGroup')))&&(member||!val('channel')||t.channel===val('channel'))&&(!val('kind')||t.category===val('kind'))&&(!val('region')||t.province===val('region'))&&(!val('status')||t.state===val('status'))&&[t.title,t.sender_name,t.destination].join(' ').toLowerCase().includes(val('search').trim().toLowerCase()));
  const rated=rows.filter(t=>t.stars);
  el('totals').textContent=`${rows.length} เรื่อง · รอรับเรื่อง ${rows.filter(t=>t.state==='new').length} · ${rated.length?'★ '+(rated.reduce((s,x)=>s+x.stars,0)/rated.length).toFixed(1)+' / 5 จาก '+rated.length+' เรื่อง':'ยังไม่มีคะแนน'}`;
  el('result').innerHTML=rows.map(t=>`<button type="button" class="item" data-open="${t.id}">
   <div class="row"><small>${esc(channel(t))} · ${esc(prov[t.province])}</small><span class="tag">${states[t.state]}</span></div>
   ${esc(t.title)}<br>${hq&&t.groups?.length?'<small>'+esc(t.groups.map(k=>data.labels[k]).join(' · '))+'</small><br>':''}<small>${names[t.category]} ${t.stars?'★ '+t.stars+'/5':''} · ${when(t.updated_at)}</small></button>`).join('')||'<p>ยังไม่มีเรื่องในรายการนี้</p>';
 }
 function channel(t){return t.channel==='consult'?t.sender_name+' → ส่วนกลาง':t.sender_name+' → '+t.destination}
 function panel(html){
  el('panel').innerHTML=html;
  if(!hq&&(!ceo||data.areas.length)){
   el('panel').insertAdjacentHTML('beforeend',`<section><button id="compose" class="primary">${member?'เขียนคำแนะนำ':'ส่งคำแนะนำ / ปรึกษา / ขอหารือกับส่วนกลาง'}</button></section>`);
   el('compose').onclick=compose;
  }
 }
 function compose(){
  ++version;err('');
  const kinds=ceo?['suggestion','consult','meeting','issue','other']:['issue','service','suggestion','praise','rating','other'];
  const provinces=ceo?Object.fromEntries(data.areas.map(x=>[x.province,prov[x.province]])):prov;
  el('panel').innerHTML=`<section><form id="form"><h2>${member?'เขียนถึง CEO จังหวัด':'หารือกับส่วนกลาง'}</h2>
  <div class="grid"><label>จังหวัด<select required id="province"><option value="">เลือกจังหวัด</option>${options(provinces)}</select></label>
  <label>${ceo?'CEO ผู้ส่ง':'ผู้รับ'}<select required id="target"></select></label>
  <label>ประเภท<select id="category">${options(Object.fromEntries(kinds.map(k=>[k,names[k]])))}</select></label></div>
  <p id="route"></p>
  ${member?`<div id="rating">คะแนนบริการ (ไม่บังคับ)</div><div class="stars">${[1,2,3,4,5].map(n=>`<button type="button" data-rate="${n}" aria-label="${n} ดาว" aria-pressed="false">★</button>`).join('')}<small id="score"></small></div>`:''}
  <label>หัวข้อ<input id="title" maxlength="140" required></label>
  <label>รายละเอียด<textarea id="message" required maxlength="3000" placeholder="${ceo?'ระบุประเด็นที่ต้องการหารือ หรือเสนอวันและเวลาที่สะดวก':'เล่าเหตุการณ์ สิ่งที่อยากให้ปรับปรุง หรือคำชม'}"></textarea></label>
  <p><small>${member?'เจ้าของกล่องผู้รับและเจ้าหน้าที่ส่วนกลางที่ได้รับสิทธิ์ใน WorkOS จะเห็นชื่อผู้ส่งและข้อความ':'เฉพาะบัญชี CEO ผู้ส่งและส่วนกลางที่ได้รับสิทธิ์ใน WorkOS จะเห็นบทสนทนานี้'} โปรดงดส่งรหัสผ่าน OTP และข้อมูลส่วนบุคคลที่ไม่จำเป็น</small></p>
  <button class="primary">ส่งข้อความ</button> <button id="cancel" type="button">ยกเลิก</button></form></section>`;
  function address(){
   const list=data.areas.filter(t=>t.province===val('province'));
   el('target').innerHTML=!val('province')?'<option value="">เลือกจังหวัดก่อน</option>':!list.length?'<option value="hq">ส่วนกลาง AgroLink</option>':(list.length>1?'<option value="">เลือก CEO จังหวัด</option>':'')+options(Object.fromEntries(list.map(t=>[t.id,[t.name,t.code,t.scope].filter(Boolean).join(' · ')])));
   el('route').textContent=ceo?'ผู้รับคือส่วนกลาง AgroLink':val('province')&&!list.length?'จังหวัดนี้ยังไม่มี CEO ที่เปิดรับเรื่อง ข้อความจะส่งถึงส่วนกลางโดยตรง':'';
  }
  if(provinces[data.province])el('province').value=data.province;
  else if(ceo&&Object.keys(provinces).length===1)el('province').value=Object.keys(provinces)[0];
  el('province').onchange=address;address();
  let stars=null;
  if(member){
   el('category').onchange=()=>{el('title').required=el('message').required=val('category')!=='rating';el('rating').textContent=val('category')==='rating'?'กรุณาเลือก 1–5 ดาว':'คะแนนบริการ (ไม่บังคับ)'};
   root.querySelectorAll('[data-rate]').forEach(b=>b.onclick=()=>{
    stars=stars===+b.dataset.rate?null:+b.dataset.rate;
    root.querySelectorAll('[data-rate]').forEach(x=>x.setAttribute('aria-pressed',String(+x.dataset.rate<=stars)));
    el('score').textContent=stars?stars+' / 5':'';
   });
  }
  el('cancel').onclick=()=>panel('');
  el('form').onsubmit=e=>{
   e.preventDefault();
   if(val('category')==='rating'&&!stars)return err('กรุณาเลือกคะแนน 1–5 ดาว');
   const body=val('message').trim()||(val('category')==='rating'?stars+' ดาว':'');
   const title=val('title').trim()||(val('category')==='rating'?'ให้คะแนนบริการ':'');
   send('',{title,body,stars,category:val('category'),province:val('province'),target:val('target')});
  };
  el('panel').scrollIntoView({block:'nearest'});
 }
 async function open(id){
  const n=++version;err('');
  try{
   const t=await api.get(endpoint+'/'+id);if(n!==version)return;
   const manage=hq||ceo&&t.channel==='member';
   panel(`<section><div class="row"><h2>${esc(t.title)}</h2><button id="close">กลับกล่องข้อความ</button></div>
   <small>${esc(channel(t))} · ${esc(prov[t.province])} · ${names[t.category]} ${t.stars?'★ '+t.stars+'/5':''}</small>
   ${t.messages.map(x=>`<article class="${x.actor}"><strong>${roles[x.actor]}</strong> · <small>${when(x.created_at)} · ${states[x.state]}</small><p>${esc(x.body)}</p></article>`).join('')}
   <form id="form"><label>${manage?'ตอบกลับ':'ส่งข้อความเพิ่มเติม'}<textarea required maxlength="3000" id="message"></textarea></label>
   ${manage?'<label>สถานะหลังตอบ<select id="state">'+options({answered:'ตอบแล้ว',working:'กำลังดำเนินการ',closed:'ปิดเรื่อง'})+'</select></label>':''}
   <small>ข้อความนี้จะแสดงให้ทุกฝ่ายในเรื่องนี้เห็น${!manage&&t.state==='closed'?' และเปิดเรื่องอีกครั้ง':''}</small>
   <div><button class="primary">ส่งคำตอบ</button></div></form></section>`);
   el('close').onclick=()=>panel('');
   el('form').onsubmit=e=>{e.preventDefault();send('/'+id,{revision:t.revision,state:manage?val('state'):undefined,body:val('message').trim()})};
   el('panel').scrollIntoView({block:'start'});
  }catch(e){err(human(e))}
 }
 async function send(path,b){
  if(!b.body||b.title==='')return err('กรุณากรอกข้อความให้ครบ');
  const buttons=root.querySelectorAll('button');buttons.forEach(x=>x.disabled=true);err('');
  try{
   const r=await api.post(endpoint+path,b);
   panel('<section role="status">บันทึกข้อความแล้ว</section>');
   await load(r.id);
  }catch(e){err(human(e))}
  finally{buttons.forEach(x=>x.disabled=false)}
 }
 async function load(id){
  const n=++version;err('');
  try{
   const result=await api.get(endpoint);
   if(n!==version)return;
   data=result;
   if(hq){
    const selected=val('memberGroup');
    el('memberGroup').innerHTML='<option value="">ทุกกลุ่ม</option>'+options(data.labels||{});
    if(data.labels?.[selected])el('memberGroup').value=selected;
   }
   el('account').textContent=data.name;
   el('inbox').hidden=false;render();
   if(id)await open(id);
   else if((member&&!data.threads.length)||(ceo&&location.hash==='#compose'&&data.areas.length))compose();
   else panel(ceo&&!data.areas.length?'<section>ยังไม่มีเขตจังหวัดที่เปิดใช้งาน</section>':'');
  }catch(e){err(human(e));el('account').textContent='ไม่สามารถเปิดกล่องข้อความได้'}
 }
 el('inbox').oninput=()=>{if(data)render()};
 el('result').onclick=e=>{const b=e.target.closest('[data-open]');if(b)open(b.dataset.open)};
 el('reload').onclick=()=>load();
 await load();
};
const root=document.getElementById('feedback');
if(!root)return;
const q=new URLSearchParams(location.search),ceo=q.get('mode')==='ceo';
const k=ceo?'agrolink_agent_session':q.get('k');
const key=/^agrolink_[a-z_]+_session$/.test(k)&&!['agrolink_admin_session','agrolink_workos_session'].includes(k)?k:null;
const session=()=>{try{return key&&JSON.parse(localStorage.getItem(key))?.access_token}catch{return null}};
const token=session();
const back=document.getElementById('back');
if(ceo)back.href='/agent/dashboard.html';
if(!token){root.innerHTML='<p>โปรดเข้าสู่ระบบแล้วเปิดเมนูคำแนะนำจากพอร์ทัลของคุณ</p><a href="/login.html">เข้าสู่ระบบ</a>';return}
if(document.referrer&&new URL(document.referrer).origin===location.origin&&new URL(document.referrer).pathname.endsWith('.html'))back.href=new URL(document.referrer).pathname;
async function request(path,body){
 if(session()!==token)throw Error('session');
 const res=await fetch(API_BASE+path,{method:body?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const data=await res.json();
 if(!res.ok)throw Object.assign(Error('request'),{body:data});
 return data;
}
window.AgroFeedback(root,ceo?'ceo':'member',{get:p=>request(p),post:request});
})();
