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
const categories={fresh_vegetable:'ผักสด',fresh_fruit:'ผลไม้',fresh_seafood:'อาหารทะเล',fresh_chicken:'ไก่สด',fresh_pork:'เนื้อหมู',fresh_fish:'ปลาน้ำจืด',food_egg:'ไข่',food_rice:'ข้าวและธัญพืช',food_dairy:'นมและผลิตภัณฑ์นม',food_ready:'อาหารปรุงสำเร็จ',food_frozen:'อาหารแช่แข็งและแปรรูป',food_honey:'น้ำผึ้ง',food_herb:'สมุนไพรและเครื่องเทศ',food_local:'อาหารพื้นบ้านและของฝาก'};
const p=$('province'),d=$('district'),root=$('content');
let territories=[],offset=0,q='',category='',epoch=0;
// สินค้าเพื่อสุขภาพและของดีประจำถิ่น (backend lib/productProof.js) ใช้ได้เมื่อส่วนกลางเปิดอำเภอนั้น
let good=params.get('healthy')==='1',std='',max='',slots=false,sort='';
const PR=window.AgroLinkProof;
// บอกเป็นประโยค (backend lib/districtAsk.js) ตอบสินค้าจริงของอำเภอนี้ ไม่สั่งซื้อให้
let said='',found=null,spot=null;
// ชุดตะกร้าที่ CEO จังหวัดจัดไว้ (backend lib/healthyBasket.js)
async function packs(box){
  const r=await request(api+'/sets?district='+d.value,null,false).catch(()=>null),t=epoch;
  if(!r?.sets.length||!box.isConnected||t!==epoch)return;
  box.hidden=false;node(box,'h2','ชุดที่จัดไว้ให้');note(box,'ของจากร้านในอำเภอนี้ ราคาตามร้านวันนี้ ตั้งเป็นตะกร้าประจำแล้วแก้จำนวน ข้ามรอบ หรือเลิกได้');
  const grid=div(box,'grid');
  for(const s of r.sets){
    const a=node(grid,'article');node(a,'h3',s.name);if(s.note)note(a,s.note);
    const ul=node(a,'ul','','pack');
    for(const l of s.lines){const li=node(ul,'li');node(li,'span',l.name+' '+n2(l.qty)+' '+l.unit);node(li,'small',l.branch+(l.state==='gone'?' · หยุดขายชั่วคราว':l.state==='short'?' · ของไม่พอตอนนี้':l.proofs.length?' · '+l.proofs.join(', '):l.local?' · สินค้าพื้นเมือง':''))}
    node(a,'div','ประมาณ '+n2(s.total)+' บาท','price');
    note(a,[s.short?'ไม่รวมของที่ยังไม่มี '+s.short+' อย่าง':'',s.proven===s.lines.length?'ทุกอย่างมีหลักฐานที่ตรวจแล้วหรือเป็นสินค้าพื้นเมือง':s.proven?'มีหลักฐานหรือเป็นสินค้าพื้นเมือง '+s.proven+' จาก '+s.lines.length+' อย่าง':'',s.shops+' ร้าน ยังไม่รวมค่าส่ง','จัดโดย '+s.by].filter(Boolean).join(' · '));
    link(a,token?'ตั้งเป็นตะกร้าประจำ':'เข้าสู่ระบบเพื่อตั้งตะกร้า',token?'market.html?from=consumer&as='+role+(dest?'&for='+dest:'')+'#newbasket='+s.set_id:'login.html?next=district&district='+d.value,true);
  }
}
function packEditor(data){
  if(!data?.ready)return;
  const box=div(root);let form=null;
  const body={district:d.value,province:territory()};
  const draw=()=>{
    box.replaceChildren();node(box,'h2','ชุดตะกร้าของอำเภอ');
    note(box,data.open?'เลือกของจากร้านที่คุณอนุมัติ ผู้ซื้อตั้งเป็นตะกร้าประจำได้ ราคาเปลี่ยนตามร้าน ห้ามใช้คำที่อ้างว่ารักษาหรือลดโรค':'เตรียมชุดไว้ก่อนได้ ผู้ซื้อจะเห็นเมื่อส่วนกลางเปิดสินค้าเพื่อสุขภาพในอำเภอนี้');
    for(const s of data.sets){
      const r=div(box,'row');node(r,'b',s.name+' ');node(r,'span',s.live?'แสดงอยู่':'ซ่อนอยู่','flag '+(s.live?'good':''));
      note(r,s.lines.map(l=>l.name+' '+n2(l.qty)+' '+l.unit+(l.state==='ok'?'':l.state==='gone'?' (หยุดขาย)':' (ของไม่พอ)')).join(', ')+' · ประมาณ '+n2(s.total)+' บาท');
      const bs=div(r,'buttons');
      button(bs,'แก้ชุดนี้',()=>{form={set_id:s.set_id,name:s.name,note:s.note||'',live:s.live,lines:s.lines.map(l=>({...l}))};draw()});
      button(bs,s.live?'ซ่อน':'แสดง',()=>send({...s,live:!s.live,toggle:true}));
    }
    if(!form){button(div(box,'buttons'),'สร้างชุดใหม่',()=>{form={name:'',note:'',live:true,lines:[]};draw();box.querySelector('input').focus()},!data.sets.length);return}
    const f=node(box,'form','','row');
    const field=(t,v,max,ph)=>{const l=node(f,'label',t),i=node(l,'input');i.value=v;i.maxLength=max;i.placeholder=ph;return i};
    const name=field('ชื่อชุด',form.name,80,'เช่น ผักสดและไข่สำหรับ 2 คน'),memo=field('คำอธิบาย (ไม่บังคับ)',form.note,200,'เช่น พอสำหรับหนึ่งสัปดาห์');
    const keep=()=>{form.name=name.value.trim();form.note=memo.value.trim();f.querySelectorAll('[data-n]').forEach(i=>{form.lines[i.dataset.n].qty=i.value})};
    form.lines.forEach((l,i)=>{const r=div(f,'pick');node(r,'span',l.name+' · '+l.branch);const q=node(r,'input');q.inputMode='decimal';q.value=l.qty;q.dataset.n=i;q.setAttribute('aria-label','จำนวน '+l.name);node(r,'span',l.unit);button(r,'เอาออก',()=>{keep();form.lines.splice(i,1);draw()})});
    const rest=data.items.filter(x=>!form.lines.some(l=>l.product_id===x.product_id&&l.branch_id===x.branch_id));
    const pl=node(f,'label','เพิ่มของ'),sel=node(pl,'select');sel.add(new Option(rest.length?'เลือกสินค้า':'ไม่มีสินค้าอื่นที่ขายอยู่',''));
    rest.forEach((x,i)=>sel.add(new Option(x.name+' · '+x.branch+' · '+n2(x.price)+' บาท/'+x.unit+(x.proofs.length?' · '+x.proofs.join(', '):''),i)));
    sel.onchange=()=>{if(sel.value==='')return;keep();const x=rest[sel.value];form.lines.push({...x,qty:x.minimum});draw()};
    const bs=div(f,'buttons'),ok=node(bs,'button','บันทึกชุด','primary');ok.type='submit';button(bs,'ยกเลิก',()=>{form=null;draw()});
    f.onsubmit=async e=>{e.preventDefault();keep();ok.disabled=true;if(form.lines.length<2){$('message').textContent='ใส่ของอย่างน้อย 2 อย่าง';ok.disabled=false;return}await send(form);if(ok.isConnected)ok.disabled=false};
  };
  const send=async s=>{
    const t=epoch;$('message').textContent='';
    try{const r=await request(api+'/manage/sets',{...body,toggle:s.toggle,set_id:s.set_id,name:s.name,note:s.note||'',live:s.live,lines:s.lines.map(l=>({product_id:l.product_id,branch_id:l.branch_id,qty:l.qty}))});if(t!==epoch)return;data=r;form=null;draw();$('message').textContent='บันทึกแล้ว'}
    catch(e){if(t!==epoch)return;const b=e.body||{};$('message').textContent=b.error==='claim_not_allowed'?'ชื่อหรือคำอธิบายมีคำที่อ้างเรื่องโรคหรือการรักษา เปลี่ยนคำก่อน':b.field==='lines'?'มีของที่หยุดขายหรือร้านออกจากตลาดแล้ว เอาออกก่อน':b.field==='qty'?'จำนวนของ '+(b.name||'สินค้า')+' ต้องไม่น้อยกว่าขั้นต่ำ':b.field==='name'?'ตั้งชื่อชุดอย่างน้อย 2 ตัวอักษร':b.error==='set_limit'?'ตั้งได้ไม่เกิน 20 ชุดต่ออำเภอ':'บันทึกไม่ได้ กรุณาลองอีกครั้ง'}
  };
  draw();
}
const clear=()=>{said='';found=null;offset=0;q='';category='';std='';max='';slots=false;sort=''};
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
const url=(m,id='')=>'district-market.html?'+new URLSearchParams({mode:m,as:role,district:d.value,...(m==='buyer'&&good?{healthy:1}:{}),...(id?{network:id}:{}),...(dest?{for:dest}:{})});
const territory=()=>territories.find(t=>t.iso_code===p.value)?.province_code;
async function request(path,body,auth=true){
  if(auth&&(!token||tokenFor(account)!==token))throw {status:401};
  const r=await fetch(API_BASE+path,{cache:'no-store',method:body?'POST':'GET',
    headers:{...(auth?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(!r.ok)throw {status:r.status,body:await r.json().catch(()=>null)};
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
const n2=v=>Number(v).toLocaleString('th-TH',{maximumFractionDigits:2});
const orderUrl=(pid,bid)=>token?'market.html?from=consumer&as='+role+(dest?'&for='+dest:'')+'#p='+pid+'/'+bid:'login.html?next=district&district='+d.value;
async function ask(){
  const body={district:d.value,text:said,healthy:good,...(spot||{})};
  const ai=token&&role!=='member';
  try{found=await request(api+(ai?'/ask/ai':'/ask'),body,Boolean(ai))}
  catch(e){if(!ai||![401,403].includes(e.status))throw e;found=await request(api+'/ask',body,false)}
}
function askBox(parent){
  const box=div(parent,'ask'),form=node(box,'form');
  const label=node(form,'label','บอกสิ่งที่อยากซื้อ'),area=node(label,'textarea');
  area.rows=3;area.maxLength=300;area.value=said;area.placeholder='เช่น นมสด 2 ขวด ไข่ไก่ 1 แผง และผักสลัด ส่งพรุ่งนี้เช้า';
  const go=node(form,'button','หาให้','primary');go.type='submit';
  form.onsubmit=async e=>{
    e.preventDefault();said=area.value.trim();
    if(said.length<2){$('message').textContent='พิมพ์ชื่อของที่อยากซื้อก่อน';area.focus();return}
    go.disabled=true;$('message').textContent='กำลังหา…';const t=epoch;
    try{await ask();if(t!==epoch)return;$('message').textContent='';askOut();$('asked').scrollIntoView({block:'start',behavior:'smooth'})}
    catch(x){if(t===epoch){if(x.status===409)$('message').textContent='ตลาดของอำเภอนี้ปิดอยู่';else error(x)}}finally{go.disabled=false}
  };
}
function askOut(){
  const box=$('asked');box.replaceChildren();box.hidden=!found;if(!found)return;
  const head=div(box,'line');node(head,'h2','ของที่หาเจอ');
  const close=node(head,'button','ปิด');close.type='button';close.onclick=()=>{found=null;askOut()};
  const day=found.date?new Date(found.date+'T12:00:00+07:00').toLocaleDateString('th-TH',{timeZone:'Asia/Bangkok',weekday:'long',day:'numeric',month:'short'}):'';
  note(box,(day||found.part_th?'ต้องการ'+[day,found.part_th].filter(Boolean).join(' ')+' · ':'')+'ตรวจชื่อ จำนวน และหน่วยก่อนสั่ง ระบบยังไม่ได้สั่งซื้อให้'+(found.by==='ai'?' · AI ช่วยแยกคำ ราคาและของมาจากร้าน':''));
  const full=found.shops.filter(s=>s.items>0);
  if(full.length){
    const sum=div(box,'shops');
    for(const s of full.slice(0,4)){
      const r=div(sum,'row');
      node(r,'b',s.name+' ');node(r,'span',s.items===found.items.length?'มีครบทุกอย่าง':'คิดยอดได้ '+s.items+' จาก '+found.items.length+' อย่าง','flag '+(s.items===found.items.length?'good':''));
      note(r,['ค่าสินค้าประมาณ '+n2(s.goods)+' บาท',s.freight?'ค่าส่ง '+n2(s.freight.total)+' บาท ระยะ '+n2(s.freight.km)+' กม. รวม '+n2(s.total)+' บาท':found.priced?'ร้านแจ้งค่าส่งก่อนยืนยัน':'ยังไม่รวมค่าส่ง'].join(' · '));
      if(found.date)note(r,s.times.length?(s.fits?'ส่งได้ ':'ไม่มีรอบ'+(found.part_th||'เวลาที่ต้องการ')+' รอบอื่นในวันนั้น ')+s.times.join(', ')+' น.':s.off?'วันนั้นร้านหยุด':s.has_slots?'วันนั้นไม่มีรอบส่งที่ว่าง':'ร้านยังไม่เปิดให้เลือกรอบส่ง ตกลงเวลาหลังสั่งซื้อ');
    }
    if(!found.priced&&navigator.geolocation){
      const b=node(div(box,'buttons'),'button','คิดค่าส่งถึงที่ฉันอยู่');b.type='button';
      b.onclick=()=>{b.disabled=true;navigator.geolocation.getCurrentPosition(async g=>{spot={lat:g.coords.latitude,lng:g.coords.longitude};try{await ask();askOut()}catch(x){error(x)}},()=>{b.disabled=false;$('message').textContent='เปิดตำแหน่งไม่ได้ ดูค่าส่งได้หลังใส่ที่อยู่ตอนสั่งซื้อ'},{timeout:10000})};
    }
  }
  for(const i of found.items){
    const r=div(box,'want');
    node(r,'h3',i.said+(i.qty?' '+n2(i.qty)+' '+i.unit:''));
    if(!i.options.length){note(r,'ยังไม่มีร้านในอำเภอนี้ขายอยู่ตอนนี้');continue}
    if(i.near)note(r,'ไม่มีชื่อตรงกัน นี่คือของที่ใกล้เคียง');
    if(i.claim&&!i.proven)note(r,found.healthy?'ยังไม่มีร้านที่มีหลักฐานผ่านการตรวจตามที่ขอ รายการนี้ชื่อใกล้เคียงเท่านั้น':'อำเภอนี้ยังไม่เปิดตรวจหลักฐานสินค้า ตรวจคำที่ร้านใช้กับร้านโดยตรง');
    for(const o of i.options){
      const c=div(r,'hit'),tx=div(c,'');
      node(tx,'b',o.name);
      if(o.proofs.length||o.local)div(tx,'').innerHTML=PR.chips(o.proofs,o.local);
      note(tx,o.branch+' · มี '+n2(o.available)+' '+o.unit);
      const why=o.why==='unit'?'ร้านขายเป็น'+o.unit+' ดูขนาดในหน้าสินค้า':o.why==='not_enough'?'ของไม่พอ':o.why==='min_qty'?'ขั้นต่ำ '+n2(o.minimum)+' '+o.unit:'';
      if(why)note(tx,why);
      const pr=div(c,'sum');node(pr,'div',n2(o.price)+' บาท / '+o.unit,'price');
      if(o.goods!==null)node(pr,'small',n2(o.need)+' '+o.unit+' ประมาณ '+n2(o.goods)+' บาท');
      link(pr,token?'ดูและสั่งซื้อ':'เข้าสู่ระบบเพื่อสั่ง',orderUrl(o.product_id,o.branch_id));
    }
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
  if(data.healthy){
    const view=div(top,'view');
    for(const [on,title,sub] of [[false,'ของสดทั้งหมด','ทุกร้านในตลาดของอำเภอนี้'],[true,'สินค้าเพื่อสุขภาพและของดีประจำถิ่น','มีหลักฐานที่ตรวจแล้ว หรือเป็นสินค้าพื้นเมือง']]){
      const b=node(view,'button',title,on===good?'primary':'');b.type='button';b.setAttribute('aria-pressed',String(on===good));node(b,'small',sub);
      b.onclick=()=>{good=on;clear();load()};
    }
  }
  askBox(top);
  const form=node(top,'form','','buttons');form.id='search';
  const term=node(form,'input');term.type='search';term.placeholder='ชื่อสินค้า ร้าน หรือชื่อตลาด';term.value=q;term.maxLength=80;term.setAttribute('aria-label','ค้นหาสินค้าหรือร้านค้า');
  const cat=node(form,'select');cat.setAttribute('aria-label','หมวดสินค้า');cat.add(new Option('ของสดทุกหมวด',''));
  for(const [k,v] of Object.entries(categories))cat.add(new Option(v,k));
  cat.value=category;
  node(form,'button','ค้นหา','primary').type='submit';
  const extra=node(form,'details');extra.open=Boolean(std||max||slots||sort);node(extra,'summary','ตัวกรองเพิ่มเติม');
  const box=div(extra,'extra');
  let pick=null;
  if(data.healthy){
    pick=node(box,'select');pick.setAttribute('aria-label','มาตรฐานหรือที่มา');pick.add(new Option('ทุกมาตรฐานและที่มา',''));
    for(const [k,v] of data.healthy.filters)pick.add(new Option(v,k));
    pick.value=std;
  }
  const most=node(box,'input');most.inputMode='decimal';most.placeholder='ราคาไม่เกิน (บาท)';most.value=max;most.maxLength=10;most.setAttribute('aria-label','ราคาต่อหน่วยไม่เกินกี่บาท');
  const order=node(box,'select');order.setAttribute('aria-label','เรียงตาม');order.add(new Option('เรียงตามชื่อ',''));order.add(new Option('ราคาต่ำสุดก่อน','price'));order.value=sort;
  const ck=node(box,'label','','ck'),only=document.createElement('input');only.type='checkbox';only.className='tick';only.checked=slots;ck.append(only,'ร้านที่เลือกรอบส่งได้');
  form.onsubmit=e=>{
    e.preventDefault();const m=most.value.replace(/[,\s]/g,'');
    if(m&&!(/^\d{1,7}(\.\d{1,2})?$/.test(m)&&Number(m)>0)){$('message').textContent='ราคาไม่เกิน ให้ใส่เป็นตัวเลข';most.focus();return}
    q=term.value.trim();category=cat.value;std=pick?pick.value:'';max=m;sort=order.value;slots=only.checked;offset=0;load();
  };
  const asked=div(root);asked.id='asked';askOut();
  const set=div(root);set.hidden=true;if(data.healthy)packs(set);
  const grid=div(root,'grid');
  for(const item of data.items){
    const tile=node(grid,'article');
    if(item.photo_url){const im=node(tile,'img','','pic');im.src=item.photo_url;im.alt='';im.loading='lazy'}
    node(tile,'small',item.category);
    node(tile,'h3',item.name);
    if(item.proofs.length||item.origin?.local)div(tile,'').innerHTML=PR.chips(item.proofs.map(z=>z.label),item.origin?.local);
    node(tile,'p',[item.branch,item.market_name,item.stall_no?'แผง '+item.stall_no:''].filter(Boolean).join(' · '));
    node(tile,'div',item.price.toLocaleString('th-TH',{maximumFractionDigits:2})+' บาท / '+item.unit,'price');
    const n=v=>Number(v).toLocaleString('th-TH',{maximumFractionDigits:2});
    note(tile,['มี '+n(item.available)+' '+item.unit,item.minimum>1?'ขั้นต่ำ '+n(item.minimum):'',item.expires_on?'หมดอายุ '+PR.day(item.expires_on):'',item.cutoff?'สั่งก่อน '+item.cutoff+' น.':'',item.slots?'เลือกรอบส่งได้':'','ยังไม่รวมค่าส่ง'].filter(Boolean).join(' · '));
    if(item.origin||item.proofs.length){
      const more=node(tile,'details');node(more,'summary','ที่มาและหลักฐาน');
      const b=div(more,'');b.innerHTML=PR.from(item.origin)+(item.origin?'<small>ร้านเป็นผู้แจ้งที่มา</small>':'')+item.proofs.map(PR.line).join('');
    }
    if(item.warn.length)div(tile,'').innerHTML=PR.warn(item);
    link(tile,token?'เลือกจำนวนและสั่งซื้อ':'เข้าสู่ระบบเพื่อสั่งซื้อ',orderUrl(item.product_id,item.branch_id),true);
  }
  if(!data.items.length)note(top,q||category||std||max||slots?'ไม่พบสินค้าที่ตรงกับการค้นหา':good&&data.healthy?'ยังไม่มีสินค้าที่ผ่านการตรวจหลักฐานหรือสินค้าพื้นเมืองในอำเภอนี้':'ยังไม่มีของสดพร้อมขายในอำเภอนี้');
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
  const rate=(data.rates||{})[shop?'sale':'freight'];
  if(rate!==undefined)note(box,rate>0?(shop?'ค่าธรรมเนียม AgroLink '+n2(rate)+'% ของค่าสินค้าที่ขายได้ ไม่คิดจากค่าส่ง ร้านเป็นผู้จ่าย':'ค่าบริหาร AgroLink '+n2(rate)+'% ของค่าขนส่ง งานที่รับของจากร้านในตลาดนี้และส่งในจังหวัด เจ้าของรถเป็นผู้จ่าย'):(shop?'ตอนนี้ไม่คิดค่าธรรมเนียมขายกับร้านในตลาดนี้':'ตอนนี้ไม่คิดค่าบริหารกับงานที่รับของจากร้านในตลาดนี้'));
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
// ยอดขายรายอำเภอ (GET /district-market/metrics) ยอดรวมของร้านที่อนุมัติ ไม่มีชื่อร้านหรือผู้ซื้อ
async function sales(){
  const t=territory();
  return t?request(api+'/metrics?province='+encodeURIComponent(t)).catch(()=>null):null;
}
function salesTable(m){
  if(!m?.districts?.length)return;
  const n=x=>Number(x).toLocaleString('th-TH',{maximumFractionDigits:0}),box=div(root);
  node(box,'h2','ยอดขายตลาดสดรายอำเภอเดือนนี้');
  const t=node(div(box,'scroll'),'table','','stack'),h=node(node(t,'thead'),'tr');
  const cols=[['อำเภอ'],['ร้าน / รถ',1],['สินค้าเพื่อสุขภาพ',1],['คำสั่งซื้อ',1],['ส่งถึงแล้ว',1],['ส่งช้า',1],['ขอคืนของ',1],['มูลค่าสินค้า',1],['ค่าธรรมเนียม',1]];
  for(const [c,r] of cols)node(h,'th',c,r?'n':'');
  const body=node(t,'tbody');
  for(const x of m.districts){
    const a=x.now,b=x.before,r=node(body,'tr');
    const vals=[x.name,n(x.shops)+' / '+n(x.drivers),x.healthy_open?n(x.healthy_items)+' รายการ':'ยังไม่เปิด',n(a.orders)+' ใบ'+(a.dropped?' (ยกเลิก '+n(a.dropped)+')':''),n(a.arrived)+' ใบ',n(a.late)+' ใบ',n(a.issues)+' ใบ',n(a.goods)+' บาท',n(a.fee)+' บาท'];
    vals.forEach((v,i)=>{const c=node(r,'td','',i?'n':'');c.dataset.l=cols[i][0];const s=node(c,'span',v);if(i===7)node(s,'small','เดือนก่อน '+n(b.goods)).style.display='block'});
  }
  const rated=m.districts.filter(x=>x.rates&&(x.rates.sale!==undefined||x.rates.freight!==undefined));
  if(rated.length)note(box,'อัตราที่ส่วนกลางตั้งไว้: '+rated.map(x=>x.name+' '+[x.rates.sale!==undefined?'ขาย '+n2(x.rates.sale)+'%':'',x.rates.freight!==undefined?'ขนส่ง '+n2(x.rates.freight)+'%':''].filter(Boolean).join(' ')).join(' · '));
  note(box,'นับเฉพาะร้านที่คุณอนุมัติ ตั้งแต่วันที่ร้านเข้าร่วม · มูลค่าสินค้าหลังหักส่วนลด ไม่รวมค่าส่ง · ค่าธรรมเนียมคือยอดที่เกิดขึ้นจริง ไม่ใช่ส่วนแบ่งของคุณ');
}
async function load(){
  const t=++epoch;
  root.replaceChildren();$('message').textContent='';menu();
  if(!d.value){
    note(div(root),'เลือกจังหวัดและอำเภอเพื่อดูข้อมูลตลาด');
    if(mode==='ceo')try{const [h,m]=await Promise.all([homeSummary(),sales()]);if(t===epoch){salesTable(m);summary(h)}}catch(e){if(t===epoch)error(e)}
    return;
  }
  history.replaceState(null,'',url(mode,params.get('network')));
  $('message').textContent='กำลังโหลด…';
  try{
    const query=new URLSearchParams({district:d.value,q,category,offset,max,sort,...(slots?{slots:1}:{}),...(std?{std}:{}),...(good?{healthy:1}:{})});
    if(mode==='ceo'){
      const data=await request(api+'/manage?district='+d.value+'&province='+encodeURIComponent(territory()));
      const [h,m,k]=await Promise.all([homeSummary().catch(()=>null),sales(),data.id?request(api+'/manage/sets?district='+d.value+'&province='+encodeURIComponent(territory())).catch(()=>null):null]);
      if(t!==epoch)return;
      manage(data);packEditor(k);salesTable(m);summary(h);
      link(div(root,'buttons'),'บทเรียนเรื่องตลาดสดประจำอำเภอ','nextgen77/academy/#market-1');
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
  d.value=selected||'';clear();load();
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
  d.onchange=()=>{clear();load()};
  districts(selected);
}
window.addEventListener('storage',()=>{if(token!==tokenFor(account))location.reload()});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
init().catch(error);
})();
