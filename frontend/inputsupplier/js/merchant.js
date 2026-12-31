(()=>{
'use strict';
const el=id=>document.getElementById(id);
const put=(id,s)=>{el(id).textContent=s};
const money=v=>Number(v).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const api=AgroLinkInputSupplierAPI,session=api.getSession();
const tools=[
 ['ซื้อสินค้าเข้าร้าน','ค้นหาร้านและสั่งสินค้า','../market.html?as=inputsupplier&from=store#shop','M2 3h3l3 13h11l3-10H6M9 20h1m8 0h1'],
 ['ผู้ช่วยจัดซื้อ AI','เทียบราคาสูงสุด 3 ร้าน','#assistant','M10 2l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 14v7m-3-3h6'],
 ['ร้านค้าของฉัน','สาขา แผงค้า และเวลาทำการ','market.html#stalls','M3 9l2-6h14l2 6v2H3zM5 11v10h14V11M10 21v-6h4v6'],
 ['ขายสินค้า','เพิ่มสินค้าและกำหนดราคา','market.html#products','M3 3h10l9 9-10 10-9-9zM8 8h1'],
 ['คำสั่งขาย','รับออเดอร์และจัดส่งให้ลูกค้า','market.html#orders','M5 4h14v17H5zM9 3h6v4H9zM9 12h6m-6 4h4'],
 ['คลังสินค้า','รับเข้าและตรวจสต๊อกตามล็อต','market.html#stock','M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M8 5l9 5'],
 ['ตรวจคุณภาพ','ขอตรวจสินค้าหรือตรวจรวมชุด','../inspection.html?from=merchant#request','M12 2l9 4v5q0 7-9 11Q3 18 3 11V6zM8 12l3 3 5-6'],
 ['ขนส่ง','เลือกรถและติดตามงาน','merchant.html?tool=truck','M2 17V5h13v12M15 9h4l3 5v3h-2M8 17h8M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0'],
 ['จัดส่งในพื้นที่','ส่งถึงลูกค้าในพื้นที่ให้บริการ','merchant.html?tool=local','M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13zM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0'],
 ['ประกาศขายด่วนทั่วไทย','ประกาศสาธารณะ ค่าประกาศ 100 บาท','../urgent-sale.html?from=merchant#post','M3 9h5l12-5v16L8 15H3zM6 15l2 6h4l-2-5M8 9v6'],
 ['การเงิน','รับเงิน คืนเงิน และค่าธรรมเนียม','market.html#money','M3 6h18v14H3zM3 6l14-4v4m4 5h-6v5h6']
];
el('menu').innerHTML=tools.map(([name,note,url,path])=>`<a class="tile" href="${url}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span><b>${name}</b><small>${note}</small></span>›</a>`).join('');
el('exit').onclick=()=>api.logout();
el('login').onclick=()=>sessionStorage.setItem('merchantLoginUntil',String(Date.now()+900000));
function notice(t){put('notice',t)}
const supplier=session?.access_token;
if(!supplier){
 el('exit').hidden=true;el('loading').hidden=true;el('guest').hidden=false;return;
}
if(session.subject_type==='organization_member'){location.replace('market.html');return;}
sessionStorage.removeItem('merchantLoginUntil');
async function call(path,method='GET',body){
 if(supplier!==api.getSession()?.access_token)throw Error('account');
 const r=await fetch(API_BASE+'/market-seller/merchant'+path,{method,cache:'no-store',headers:{Authorization:'Bearer '+supplier,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'failed');
 return data;
}
const month=el('month');
month.value=new Date(Date.now()+7*3600000).toISOString().slice(0,7);
// ร้านอาหารสด: แผงวันนี้อยู่บนสุด โหลดใหม่ทุก 1 นาทีเมื่อเปิดหน้าอยู่ (js/stall-today.js)
async function stall(){
 try{
  const r=await fetch(API_BASE+'/market-seller/today',{cache:'no-store',headers:{Authorization:'Bearer '+supplier}});
  if(!r.ok)return;
  const d=await r.json();
  if(d.food){put('portalName','พอร์ทัลร้านค้า');put('oldPortal','แค็ตตาล็อกและแพ็กเกจร้าน');document.title='AgroLink พอร์ทัลร้านค้า';}
  if(d.plant){put('portalName','พอร์ทัลโรงเชือด');document.title='AgroLink พอร์ทัลโรงเชือด';}
  if(d.importer){put('portalName','พอร์ทัลผู้นำเข้า');document.title='AgroLink พอร์ทัลผู้นำเข้า';}
  if(d.cold){put('portalName','พอร์ทัลห้องเย็น');document.title='AgroLink พอร์ทัลห้องเย็น';}
  if(!d.show)return;
  const open=el('stall').querySelector('details')?.open;
  el('stall').innerHTML=AgroLinkStallToday.html(d);el('stall').hidden=false;el('arriveBtn').hidden=true;
  if(open&&el('stall').querySelector('details'))el('stall').querySelector('details').open=true;
 }catch{/* ส่วนอื่นของหน้าใช้ได้ตามปกติ */}
}
setInterval(()=>{if(!document.hidden&&!el('home').hidden)stall();},60000);
// ร้านบอกว่าเป็นแผง โรงเชือด หรือผู้นำเข้าขายท้ายตู้
el('stall').addEventListener('click',async e=>{
 const b=e.target.closest('[data-kind]');if(!b)return;b.disabled=true;
 const r=await fetch(API_BASE+'/market-seller/profile',{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+supplier},body:JSON.stringify({kind:b.dataset.kind})}).catch(()=>null);
 if(r&&r.ok)await stall();else{b.disabled=false;notice('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');}
});
let summary=null,epoch=0;
async function refresh(){
 const id=++epoch;
 summary=null;notice('');el('loading').hidden=false;el('home').hidden=true;
 try{
  const d=await call('?month='+encodeURIComponent(month.value));
  if(id!==epoch)return;
  summary=d;
  put('shopName',d.name);put('branches',d.branches+' สาขาที่เปิดอยู่');
  for(const key of ['bought','sold'])put(key,money(d[key]));
  put('profit',d.profit==null?'รอต้นทุนขาย':money(d.profit));
  put('costNote',d.cost==null?'กรอกต้นทุนขายด้านล่าง':'ต้นทุนขาย '+money(d.cost)+' บาท');
  put('sales',d.sales+' คำสั่งขาย');put('purchases',d.purchases+' คำสั่งซื้อ');
  el('cost').value=d.cost??'';
  await stall();if(id!==epoch)return;
  el('home').hidden=false;assistant();
 }catch(e){
  if(id!==epoch)return;
  if(['kyb_not_verified','role_not_verified'].includes(e.message))notice('ร้านต้องผ่านการตรวจสอบบัญชีและสิทธิ์ผู้ขายก่อนใช้งาน กรุณาตรวจสถานะที่พอร์ทัลผู้จำหน่ายปัจจัยการผลิต');
  else if(e.message==='staff_permission_denied')location.replace('market.html');
  else notice('เปิดข้อมูลร้านไม่ได้ โปรดโหลดอีกครั้ง หรือตรวจสอบบัญชีที่พอร์ทัลผู้จำหน่ายปัจจัยการผลิต');
 }finally{if(id===epoch)el('loading').hidden=true;}
}
month.onchange=()=>{if(!month.value||!month.validity.valid)month.value=summary?.month||new Date(Date.now()+7*3600000).toISOString().slice(0,7);put('saved','');refresh()};
el('costForm').onsubmit=async e=>{
 e.preventDefault();if(!summary||summary.month!==month.value)return;
 const btn=e.target.querySelector('button');btn.disabled=month.disabled=true;
 try{
  await call('/cost','PUT',{cost:el('cost').value,revision:summary.revision,month:summary.month});
  put('saved','บันทึกแล้ว');await refresh();
 }catch(err){put('saved',err.message==='version_conflict'?'ข้อมูลเปลี่ยนแล้ว กรุณาโหลดใหม่ก่อนบันทึก':'บันทึกไม่ได้ กรุณาตรวจยอดและลองใหม่');}
 finally{btn.disabled=month.disabled=false;}
};
function assistant(){
 el('assistant').hidden=location.hash!=='#assistant';
 if(!el('assistant').hidden)el('assistant').scrollIntoView();
}
window.addEventListener('hashchange',assistant);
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
   link.href='../market.html?as=inputsupplier&from=store#p='+r.product_id+'/'+r.branch_id;
   row.append(item,link);el('offers').append(row);
  }
 }catch{put('offers','ค้นหาไม่ได้ โปรดตรวจชื่อสินค้า จำนวนและหน่วย แล้วลองใหม่');}finally{btn.disabled=false;}
};
async function delivery(local){
 el('loading').hidden=true;el('delivery').hidden=false;
 put('deliveryTitle',local?'จัดส่งในพื้นที่':'เรียกรถและติดตามงานขนส่ง');
 for(const name of local?['transport-file','local-delivery']:['transport-file','multi-stop','rig-ui','border-ui','finance-ui','transport-request']){
  await new Promise((ok,no)=>{const s=document.createElement('script');s.onload=ok;s.onerror=no;s.src='../js/'+name+'.js';document.body.append(s)});
 }
 const toast=(message,bad)=>{const t=el('toast');t.textContent=message;t.className='toast show'+(bad?' error':'');clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.className='toast',4000)};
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
 (local?AgroLinkLocalDelivery:AgroLinkTransportRequest).mount(el('transport'),{api:transportApi,toast,trackPage:'../transport-track.html',account:'agrolink_inputsupplier_session'});
}
const tool=new URLSearchParams(location.search).get('tool');
if(['local','truck'].includes(tool))delivery(tool==='local').catch(()=>notice('โหลดบริการขนส่งไม่ได้ กรุณาลองใหม่'));else refresh();
})();
