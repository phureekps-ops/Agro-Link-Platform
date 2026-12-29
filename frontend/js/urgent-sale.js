(()=>{
'use strict';
const el=id=>document.getElementById(id);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>Number(v).toLocaleString('th-TH',{maximumFractionDigits:2});
const date=v=>new Date(v).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
const root=API_BASE+'/urgent-sales',ops=API_BASE+'/admin/urgent-sales';
const admin=()=>location.hash==='#finance';
const account=el('account');
const token=()=>JSON.parse(localStorage.getItem(admin()?'agrolink_admin_session':account.value)||'{}').access_token;
for(const k of Object.keys(localStorage)){
 if(!/^agrolink_[a-z_]+_session$/.test(k)||['agrolink_admin_session','agrolink_insurance_demo_session'].includes(k))continue;
 try{
  const s=JSON.parse(localStorage[k]),p=JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  if(['member','farmer','organization'].includes(p.subjectType)&&p.exp*1000>Date.now())account.add(new Option(s.display_name||s.org_name||k.split('_')[1],k));
 }catch{}
}
if(new URLSearchParams(location.search).get('from')==='consumer'){
 const as=new URLSearchParams(location.search).get('as');
 const key='agrolink_'+as+'_session';
 if(!['buyer','farmer'].includes(as)||!Array.from(account.options).some(o=>o.value===key)){
  location.replace('/login.html?next=consumer');return;
 }
 account.value=key;account.disabled=true;
 const back=document.createElement('a');back.href='/consumer.html?as='+as;back.textContent='← สมาชิกทั่วไป';
 document.querySelector('nav.tabs')?.prepend(back);
}
if(new URLSearchParams(location.search).get('from')==='merchant'){
 if(!Array.from(account.options).some(o=>o.value==='agrolink_inputsupplier_session')){
  location.replace('/inputsupplier/merchant.html');return;
 }
 account.value='agrolink_inputsupplier_session';
 const back=document.createElement('a');back.href='/inputsupplier/merchant.html';back.textContent='← พอร์ทัลร้านค้า';
 document.querySelector('nav.tabs')?.prepend(back);
}
account.hidden=!account.options.length;
let items=[],list=[],data={},busy=false,top=false,active='';
const say=msg=>{el('status').textContent=msg};
const errors={invalid_amount:'กรุณากรอกยอดค่าสินค้าที่ตกลงกัน',amount_changed:'ยอดเปลี่ยนแล้ว กรุณาโหลดใหม่',accept_rate:'โปรดยืนยันค่าธรรมเนียมผู้ขาย 2%',duplicate:'เลขอ้างอิงหรือข้อเสนอนี้ถูกใช้แล้ว',invalid_input:'กรุณาตรวจข้อมูลให้ครบ',invalid_image:'กรุณาเลือกรูป JPEG, PNG หรือ WebP ขนาดเล็กลง',invalid_reference:'ใช้เลขอ้างอิงธนาคาร 6–80 ตัวอักษรภาษาอังกฤษหรือตัวเลข',unavailable:'สถานะเปลี่ยนแล้ว กรุณาโหลดใหม่',verify_payment:'ยอดเงินหรือเลขอ้างอิงไม่ตรงกัน',limit:'ส่งประกาศครบโควตาวันนี้แล้ว'};
async function api(path,body,image=false){
 const auth=token();
 if(!auth)throw Error('กรุณาเข้าสู่ระบบ');
 const r=await fetch((admin()?ops:root)+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+auth,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});
 if(image&&r.ok)return URL.createObjectURL(await r.blob());
 const d=await r.json();
 if(!r.ok)throw Error(errors[d.error]||([401,403].includes(r.status)?'กรุณาเข้าสู่ระบบด้วยบัญชีที่มีสิทธิ์':'ดำเนินการไม่สำเร็จ กรุณาลองอีกครั้ง'));
 return d;
}
const button=(k,t,id,more='')=>`<button type="button" data-action="${k}" data-id="${id}" ${more}>${t}</button>`;
const login='<a href="/login.html">เข้าสู่ระบบ</a> หรือ <a href="/signup.html">สมัครสมาชิก</a>';
const valid=a=>a.state==='live'&&Date.parse(a.expires_at)>Date.now();
const label=a=>a.state==='live'&&!valid(a)?'หมดอายุ':({review:'รอตรวจประกาศ',approved:'ผ่านการตรวจ · รอชำระเงิน',checking:'กำลังตรวจยอดโอน',live:'เผยแพร่แล้ว',sold:'ขายหมดแล้ว',closed:'ปิดประกาศแล้ว',rejected:'ไม่ผ่านการตรวจ'})[a.state];
function card(a){
 return `<h3>${esc(a.title)}</h3><b>${money(a.price)} บาท/${esc(a.unit)}</b>
 <p>จำนวน ${money(a.qty)} ${esc(a.unit)} · ${esc(a.spec)}</p><small>รับที่ ${esc(a.pickup)} · ${esc(a.province_name_th)}</small>
 ${a.expires_at?`<time>สิ้นสุด ${date(a.expires_at)} น.</time>`:''}`;
}
function render(){
 const term=el('term').value.trim().toLowerCase();
 let rows=items.filter(a=>Date.parse(a.expires_at)>Date.now()&&(!el('where').value||a.province===el('where').value)&&(!el('unit').value||a.unit===el('unit').value)&&[a.title,a.spec,a.pickup,a.province_name_th].join(' ').toLowerCase().includes(term));
 if(top){
  if(new Set(rows.map(a=>a.unit)).size>1){say('กรุณาเลือกหน่วยเดียวกันเพื่อเปรียบเทียบราคา');el('unit').focus();return}
  rows.sort((a,b)=>a.price-b.price);rows=rows.slice(0,3);
 }
 el('total').textContent=(top?'ราคาต่ำสุด · ':'ประกาศที่เปิดขาย · ')+rows.length+' รายการ';
 el('items').innerHTML=rows.map(a=>`<article id="sale-${a.id}"><img loading="lazy" src="${root}/${a.id}/photo" alt="${esc(a.title)}">${card(a)}
 <div class="actions">${button('offer','เสนอซื้อ',a.id)}${button('inspect','ตรวจคุณภาพก่อนซื้อ',a.id)}${button('truck','เรียกรถ',a.id,'class="soft"')}</div></article>`).join('')||'<div class="panel">ยังไม่มีประกาศที่ตรงกับเงื่อนไขนี้ <a href="#post">ลงประกาศขายด่วน →</a></div>';
}
async function market(){
 const r=await fetch(root,{cache:'no-store'});if(!r.ok)throw Error('โหลดประกาศไม่สำเร็จ');
 data=await r.json();items=data.items;
 const provinceOptions=data.provinces.map(p=>`<option value="${esc(p.province_code)}">${esc(p.province_name_th)}</option>`).join('');
 el('where').innerHTML='<option value="">ทุกจังหวัด</option>'+provinceOptions;
 el('origin').innerHTML='<option value="">เลือกจังหวัด</option>'+provinceOptions;
 el('unit').innerHTML='<option value="">ทุกหน่วย</option>'+[...new Set(items.map(a=>a.unit))].map(u=>`<option>${esc(u)}</option>`).join('');
 const target=new URLSearchParams(location.search).get('id');
 if(target&&items.some(a=>a.id===target))items.sort((a,b)=>Number(b.id===target)-Number(a.id===target));
 render();
 if(target&&!location.hash)el('sale-'+target)?.scrollIntoView();
}
function commission(a,finance=false){
 if(!a.goods)return '';
 const detail=`<p>ยอดค่าสินค้า ${money(a.goods)} บาท · ค่าธรรมเนียมผู้ขาย 2% <b>${money(a.commission)} บาท</b></p>`;
 if(!a.due_at||!Number(a.commission))return detail;
 if(a.settled_at)return detail+`<p>ชำระแล้ว · ${date(a.settled_at)}</p>`;
 if(a.reported_ref)return detail+`<p>รอตรวจยอดโอน · ${esc(a.reported_ref)}</p>`+(finance?
  button('verify-fee','ยืนยันยอดเข้าบัญชีจริง',a.id)+button('retry-fee','ขอข้อมูลใหม่',a.id):'');
 if(finance)return detail+'<p>ค้างชำระ</p>';
 const pay=a.payment;
 return detail+`<p>${esc(a.reason)}</p>`+(pay?`<p>โอนค่าธรรมเนียมการขายให้ ${esc(pay.name)} · ${esc(pay.mask)} หากโอนแล้วอย่าโอนซ้ำ</p>${pay.svg}${button('report-fee','แจ้งโอนค่าธรรมเนียมการขาย',a.id)}`:'<p>รอเปิดรับชำระ กรุณาอย่าโอน</p>');
}
function shipping(a){
 if(a.state!=='sold')return '';
 const j=a.shipment;
 if(!j)return `<div class="actions">${a.can_book?button('ship','เลือกรถขนส่ง',a.id):'กรุณาเลือกบัญชีเกษตรกรหรือองค์กรที่ผูกกับสมาชิกนี้เพื่อเรียกรถ'}${button(a.selected?'inspect':'inspect-own','ตรวจคุณภาพก่อนขึ้นรถ',a.id,'class="soft"')}</div>`;
 const state={open:'รอผู้ขนส่ง',assigned:'ได้รถแล้ว',picked_up:'รับสินค้าแล้ว',in_transit:'กำลังขนส่ง',delivered:'ส่งถึงแล้ว',completed:'เสร็จสิ้น'};
 return `<p>งานขนส่ง ${esc(j.no)} · ${esc(state[j.status]||j.status)}</p><div class="actions">
 ${j.manage?button('ship','ดูงานขนส่งและข้อเสนอราคา',a.id):''}
 ${j.track?`<a href="/transport-track.html?t=${encodeURIComponent(j.track)}">ติดตามรถและยืนยันรับสินค้า</a>`:''}</div>`;
}
async function personal(){
 const d=await api('/mine');
 list=[...d.rows,...d.bids];
 el('mine').innerHTML='<h2>ประกาศของฉัน</h2>'+ (d.rows.map(a=>`<article><small>${a.id}</small><strong class="alert">${label(a)}</strong>${card(a)}<p>${esc(a.note)}</p>${commission(a)}${shipping(a)}
 ${a.state==='approved'?(d.pay?`<p>ชำระ 100 บาทให้ ${esc(d.pay.name)} · ${esc(d.pay.mask)} เท่านั้น<br>ตรวจสอบชื่อผู้รับก่อนโอน หากจ่ายแล้วไม่ต้องโอนซ้ำ</p>${d.pay.svg}${button('notify','แจ้งเลขอ้างอิงการโอน',a.id)}`:'รอเปิดรับชำระเงิน กรุณาอย่าโอน'):''}
 ${valid(a)?`<div class="actions">${button('inspect-own','ตรวจสินค้าเข้าแผง',a.id)}${button('truck','เรียกรถขนส่ง',a.id)}${a.buyer?button('reset','ยกเลิกการเลือกผู้ซื้อ',a.id):button('close','ปิดประกาศ',a.id)}</div>
 <h3>ข้อเสนอซื้อ (${a.offers.length})</h3>${a.offers.map(o=>`<hr><p>${esc(o.terms)} · ${esc(o.contact)}</p>${a.buyer===o.buyer?'รอผู้ซื้อยืนยันการซื้อขาย':a.buyer?'':button('select','ยืนยันว่าขายหมดให้รายนี้',a.id,`data-buyer="${o.buyer}"`)}`).join('')}`:''}</article>`).join('')||'<p>ยังไม่มีประกาศ</p>')+
 '<h2>ข้อเสนอซื้อของฉัน</h2>'+ (d.bids.map(a=>`<article>${card(a)}<p>${esc(a.terms)} · ${label(a)}</p>${a.goods?`<p>ยอดค่าสินค้าที่ตกลง ${money(a.goods)} บาท ไม่รวมค่าขนส่งและค่าตรวจสินค้า</p>`:''}<div class="actions">${a.selected&&a.goods&&valid(a)?button('confirm','ยืนยันซื้อขายสำเร็จ',a.id):''}${a.selected?shipping(a):''}${valid(a)?button('truck','เรียกรถ',a.id):''}</div></article>`).join('')||'ยังไม่มีข้อเสนอ');
}
async function finance(){
 const d=await api('');list=d.rows;
 const sum=k=>money(list.reduce((n,a)=>n+Number(a[k]||0),0));
 el('finance').innerHTML=`<h2>ตรวจประกาศและยอดโอน · ${d.enabled?'เปิดรับชำระ':'ยังไม่เปิดรับชำระ'}</h2>
 <div class="stats">รายรับ ${sum("fee")} บาท · ส่วนกลาง ${sum('hq')} · CEO ผู้ขาย ${sum('seller_amount')} · CEO ผู้ซื้อ ${sum('buyer_amount')} · พักไว้ ${sum('held')} · Reward ${sum('reward')} · Marketing ${sum('marketing')}<br>ยอดจัดสรรสะสม ยังไม่ใช่ยอดโอนจ่าย</div>`+
 list.map(a=>`<article><small>${a.id} · ${date(a.created_at)}</small><b>${label(a)}</b>${card(a)}
 ${a.state==='review'?`<img data-review="${a.id}" alt="กำลังโหลดรูปสินค้า"><div class="actions">${button('approve','ผ่านการตรวจ',a.id,'disabled')}${button('reject','ตีกลับ',a.id)}</div>`:''}
 ${a.state==='checking'?`<p>เลขที่แจ้ง ${esc(a.transfer_ref)} · ตรวจยอดเข้าบัญชีจริงก่อนยืนยัน</p>${button('publish','ยืนยันรับ 100 บาทและเผยแพร่',a.id)} ${button('retry','ขอตรวจข้อมูลการโอนใหม่',a.id)}`:''}
 ${a.bank_ref?`<p>${esc(a.bank_ref)} · ${date(a.paid_at)} · ส่วนกลาง ${a.hq} · ฝั่งผู้ขาย ${esc(a.seller_name)} ${a.seller_amount} · ฝั่งผู้ซื้อ ${esc(a.buyer_name)} ${a.buyer_amount} · พักไว้ ${a.held} · Reward ${money(a.reward)} · Marketing ${money(a.marketing)}</p>`:''}
 ${commission(a,true)}${valid(a)?button('withdraw','ถอนประกาศ',a.id):''}</article>`).join('');
 for(const img of document.querySelectorAll('[data-review]')){
  if(!admin())break;
  img.onload=()=>{URL.revokeObjectURL(img.src);img.parentElement.querySelector('[data-action=approve]').disabled=false};
  img.src=await api('/'+img.dataset.review+'/photo',null,true);
 }
}
async function view(){
 active=['post','mine','finance'].includes(location.hash.slice(1))?location.hash.slice(1):'market';
 if(active==='market'&&items)render();
 for(const key of ['post','mine','finance','market'])el(key).hidden=key!==active;
 document.querySelectorAll('.tabs a').forEach(a=>a.classList.toggle('on',a.hash==='#'+active));
 say('');
 if(active==='finance'||active==='mine')el(active).textContent='กำลังโหลด…';
 try{
  if(active==='finance')await finance();
  if(active==='mine')await personal();
  if(active==='post'&&!data.enabled)say('ส่งให้ตรวจได้ แต่ยังไม่เปิดรับชำระเงิน โปรดอย่าโอนเงิน');
  if(['mine','post'].includes(active)&&!token()){el(active).hidden=true;el('status').innerHTML=login+' เพื่อจัดการประกาศ'}
 }catch(e){el(active).hidden=true;if(!admin()&&!token())el('status').innerHTML=login;else say(e.message)}
}
async function jpeg(f){
 if(!f||!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>12000000)throw Error(errors.invalid_image);
 const img=await createImageBitmap(f),c=document.createElement('canvas'),k=Math.min(1,1280/Math.max(img.width,img.height));
 c.width=img.width*k;c.height=img.height*k;c.getContext('2d').drawImage(img,0,0,c.width,c.height);img.close();
 return c.toDataURL('image/jpeg',.8).split(',')[1];
}
async function run(fn){
 if(busy)return;busy=true;
 try{await fn()}catch(e){alert(e.message)}finally{busy=false}
}
el('create').onsubmit=e=>{e.preventDefault();run(async()=>{
 const body=Object.fromEntries(new FormData(e.target));body.photo=await jpeg(el('photo').files[0]);
 await api('',body);e.target.reset();location.hash='mine';window.scrollTo(0,0);
})};
el('bid').onsubmit=e=>{e.preventDefault();run(async()=>{
 await api('/'+el('offer').dataset.id+'/offer',Object.fromEntries(new FormData(e.target)));
 el('offer').close();e.target.reset();location.hash='mine';
})};
el('cancel').onclick=()=>el('offer').close();
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-action]');if(!b)return;
 const {id,action,buyer}=b.dataset,a=(active==='market'?items:list).find(x=>x.id===id);
 if(action==='inspect'||action==='inspect-own'){
  agroInspectionDraft({account:account.value,origin:'ประกาศขายด่วน',role:action==='inspect'?'buyer':'seller',place:a.pickup+' '+a.province_name_th,
    items:[{name:a.title,quantity:a.qty+' '+a.unit,criteria:a.spec,shop:a.pickup}]});return;
 }
 if(action==='ship'){
  sessionStorage.setItem('urgentAccount:'+id,account.value);
  location.href='/transport-request.html?from=urgent&v=ship1&sale='+encodeURIComponent(id);return;
 }
 if(action==='truck'){
  sessionStorage.setItem('urgentCargo',JSON.stringify({cargo_desc:a.title,origin_name:a.pickup,origin_province:a.province_name_th,quantity:a.qty,quantity_unit:a.unit}));
  location.href='/transport-request.html?from=urgent';return;
 }
 if(action==='offer'){
  if(!token()){el('status').innerHTML=login+' เพื่อเสนอซื้อ';el('status').scrollIntoView();return}
  el('bidTitle').textContent='เสนอซื้อ '+a.title;el('offer').dataset.id=id;el('offer').showModal();return;
 }
 run(async()=>{
  const body={buyer};
  let summary=b.textContent+' · '+a.title;
  if(action==='select'){
   const raw=prompt('ยอดค่าสินค้ารวมที่ตกลงขายจริง (บาท) ไม่รวมค่าขนส่งและค่าตรวจสินค้า');
   if(raw===null)return;
   const goods=raw.trim();
   if(!/^[0-9]{1,10}([.][0-9]{1,2})?$/.test(goods)||Number(goods)<=0)throw Error(errors.invalid_amount);
   body.goods=goods;body.acceptRate=2;
   const fee=Math.floor((Math.round(Number(goods)*100)+25)/50)/100;
   summary+=`\nยอดสินค้า ${money(goods)} บาท\nเมื่อผู้ซื้อยืนยัน คุณต้องชำระค่าธรรมเนียม 2% จำนวน ${money(fee)} บาท เพิ่มจากค่าลงประกาศ 100 บาท\nยอมรับและเลือกผู้ซื้อรายนี้`;
  }
  if(action==='confirm'){
   body.goods=a.goods;summary+=`\nยอดค่าสินค้า ${money(a.goods)} บาท ไม่รวมค่าขนส่งและค่าตรวจสินค้า`;
  }
  if(['notify','publish','report-fee','verify-fee'].includes(action)){body.ref=prompt('เลขอ้างอิงธุรกรรมธนาคาร');if(!body.ref)return}
  if(['publish','verify-fee'].includes(action)){body.amount=Number(prompt('จำนวนเงินที่ตรวจพบในบัญชี (บาท)'));body.received=true}
  if(['reject','retry','withdraw','retry-fee'].includes(action)){body.note=prompt('ระบุเหตุผล');if(!body.note)return}
  if(!confirm(summary+' ใช่หรือไม่?'))return;
  await api('/'+id+'/'+action,body);
  await market();await view();
  if(action==='confirm')el('mine').querySelector(`[data-id="${id}"]`)?.closest('article')?.scrollIntoView({block:'center'});
 });
});
el('find').onsubmit=e=>{e.preventDefault();say('');top=false;render()};
el('cheap').onclick=()=>{say('');top=true;render()};
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
if(Speech){el('voice').hidden=false;el('voice').onclick=()=>{
 const s=new Speech();s.lang='th-TH';s.onresult=e=>{el('term').value=e.results[0][0].transcript;el('cheap').click()};s.onerror=()=>say('กรุณาพิมพ์ชื่อสินค้าแทน');s.start();
}}
if(window.LanguageModel?.availability)LanguageModel.availability().then(state=>{
 if(state!=='available')return;el('ai').hidden=false;
 el('ai').onclick=()=>run(async()=>{
  const model=await LanguageModel.create();
  try{
   const q=await model.prompt('Extract just the Thai product name, no explanation or punctuation, from this shopping request: '+el('term').value);
   el('term').value=q.trim();el('cheap').click();
  }finally{model.destroy()}
 });
}).catch(()=>{});
window.addEventListener('pageshow',event=>{if(event.persisted&&active==='mine')view()});
window.onhashchange=view;account.onchange=view;
setInterval(()=>{if(active==='market'&&items.some(a=>Date.parse(a.expires_at)<=Date.now())){items=items.filter(a=>Date.parse(a.expires_at)>Date.now());render()}},15000);
market().then(view).catch(()=>say('โหลดตลาดไม่สำเร็จ โปรดลองอีกครั้ง'));
})();
// Keep the source form open. Only pass editable product fields, never session tokens.
function agroInspectionDraft(draft){
 const tab=window.open('about:blank','_blank');
 if(tab)tab.opener=null;
 const dest=tab||window;
 dest.sessionStorage.setItem('agrolink_qc_draft',JSON.stringify({...draft,at:Date.now()}));
 dest.location.href='/inspection.html?from=order#'+(draft.items?.length>1?'bundle':'request');
}
