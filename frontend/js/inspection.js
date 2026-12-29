(()=>{
'use strict';
const $=id=>document.getElementById(id),box=$('content'),account=$('account');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={fair:'ความซื่อสัตย์และเป็นกลาง',detail:'ความละเอียดในการตรวจ',time:'ความรวดเร็วและตรงต่อเวลา',communication:'การสื่อสารและบริการ',accuracy:'ผลตรวจตรงกับสินค้าจริงเพียงใด'};
const labels={buyer:'ผู้ซื้อ',seller:'ผู้ขาย',stall:'เจ้าของแผงรับฝากขาย',supplier:'ผู้ขาย',pending:'รอตรวจรีวิว',approved:'นำคะแนนมาคำนวณแล้ว',excluded:'ไม่นับคะแนน',disputed:'อยู่ระหว่างอุทธรณ์',pass:'ผ่าน',note:'มีข้อสังเกต',fail:'ไม่ผ่าน',transport:'อาจเสียหายจากการขนส่ง',low:'พบคะแนนต่ำ',conflict:'ผลตรวจสินค้าไม่ผ่าน',repeat:'คู่เดิมรีวิวหลายงาน',service:'หลังรับรายงาน',receipt:'หลังรับสินค้า',appeal:'อุทธรณ์',reply:'ชี้แจง'};
const errors={confirm_price:'กรุณาโหลดหน้าใหม่เพื่อยืนยันค่าตรวจ',keywords:'กรอกตลาดและสินค้าที่ตรวจได้อย่างน้อยคำละ 2 ตัวอักษร',bank_ref:'กรุณาตรวจสอบเลขอ้างอิงและจำนวนเงิน',loading:'กรุณาเลือกเวลาในอนาคตตามเวลาประเทศไทย',quote:'กรุณาตรวจราคา สถานะตอบรับ และเวลาขึ้นรถอีกครั้ง',items:'กรุณาระบุสินค้าอย่างน้อย 2 รายการ',incomplete:'กรุณาตรวจให้ครบทุกสินค้า',denied:'บัญชีนี้ไม่มีสิทธิ์ดำเนินการ หรือเป็นบัญชีสาธิต',duplicate:'มีข้อมูลรายการนี้แล้ว กรุณาเปิดงานใหม่อีกครั้ง',unknown_member:'ไม่พบเลขสมาชิกที่ใช้งานได้',assignment:'มอบหมายไม่ได้ กรุณาตรวจสอบผู้ตรวจและเจ้าของงาน',file:'ใช้ภาพ JPEG หรือคลิป MP4 ไม่เกิน 3 MB',changed:'ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่',invalid:'กรุณาตรวจสอบข้อมูลที่กรอก',under_review:'รอการพิจารณาอุทธรณ์ก่อน'};
const date=x=>new Date(x).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
const ops=()=>['#admin','#fees'].includes(location.hash);
const token=()=>JSON.parse(localStorage.getItem(ops()?'agrolink_admin_session':account.value)||'{}').access_token;
const msg=s=>{$('msg').textContent=s};
for(const k of Object.keys(localStorage)){
 if(!/^agrolink_[a-z_]+_session$/.test(k)||k==='agrolink_admin_session'||k.includes('demo'))continue;
 try{
  const s=JSON.parse(localStorage[k]),p=JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  if(['member','farmer','organization'].includes(p.subjectType)&&p.exp*1000>Date.now())account.add(new Option(s.display_name||s.org_name||k.split('_')[1],k));
 }catch{}
}
if(new URLSearchParams(location.search).get('from')==='merchant'){
 if(!Array.from(account.options).some(o=>o.value==='agrolink_inputsupplier_session')){
  location.replace('/inputsupplier/merchant.html');return;
 }
 account.value='agrolink_inputsupplier_session';
 const back=document.createElement('a');back.href='/inputsupplier/merchant.html';back.textContent='← พอร์ทัลร้านค้า';
 document.querySelector('nav.tabs')?.prepend(back);
}
let draft,enabled=false;
try{
 const d=JSON.parse(sessionStorage.getItem('agrolink_qc_draft'));
 if(new URLSearchParams(location.search).get('from')==='order'&&Date.now()-d.at<3600000&&d.items?.length){
  draft=d;
  if(d.account&&Array.from(account.options).some(a=>a.value===d.account))account.value=d.account;
 }
}catch{}
function fillDraft(){
 if(!draft)return;
 const multi=draft.items.length>1;
 const f=box.querySelector(multi?'[data-action=bundle]':'[data-action=request]');
 if(!f)return;
 const put=(root,key,v)=>{
  const input=root.querySelector('[name="'+key+'"]');
  if(input&&v)input.value=String(v).slice(0,input.maxLength>0?input.maxLength:200);
 };
 put(f,'place',draft.place);
 if(multi){
  $('lines').innerHTML=draft.items.map(()=>itemRow()).join('');
  Array.from($('lines').children).forEach((row,i)=>{
   for(const k of ['name','quantity','shop','criteria'])put(row,k,draft.items[i][k]);
  });
 }else{
  const a=draft.items[0];
  put(f,'role',draft.role);
  put(f,'item',[a.name,a.quantity,a.shop!==draft.place?a.shop:'',draft.loading?'ขึ้นรถ '+draft.loading:'',a.criteria].filter(Boolean).join(' · '));
 }
 const hint=document.createElement('p');hint.className='stats';
 hint.textContent='ข้อมูลจาก'+draft.origin+' · ตรวจสอบบัญชี ปริมาณ หน่วย และจุดนัดตรวจ'+(multi?'รวมที่เดียวกัน':'')+' ก่อนส่งคำขอ';
 f.prepend(hint);
}
async function api(path,body,file=false){
 const headers={};
 if(path!=='/profiles')headers.Authorization='Bearer '+token();
 if(body)headers['Content-Type']='application/json';
 const r=await fetch(API_BASE+(ops()?'/admin':'')+'/inspections'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,cache:'no-store'});
 if(!r.ok){const a=await r.json();throw Error(errors[a.error]||(r.status===401?'กรุณาเข้าสู่ระบบใหม่':r.status===403?'ไม่มีสิทธิ์เข้าถึง':'โหลดข้อมูลไม่สำเร็จ'))}
 return file?r.blob():r.json();
}
const input=(k,label,max,min=1,required=true)=>`<label>${label}<input name="${k}" maxlength="${max}" minlength="${min}" ${required?'required':''}></label>`;
const note=(label,k='note',max=600,req=true)=>`<label>${label}<textarea name="${k}" rows="3" maxlength="${max}" ${req?'minlength="3" required':''}></textarea></label>`;
const attach='<label>แนบหลักฐานให้ส่วนกลาง (ไม่บังคับ) · JPEG หรือ MP4 ไม่เกิน 3 MB<input type="file" name="file" accept="image/jpeg,video/mp4"></label><small>ปิดบังข้อมูลส่วนบุคคลที่ไม่เกี่ยวข้องก่อนแนบ</small>';
const form=(action,body,cta,key='',more='')=>`<form data-action="${action}" data-key="${esc(key)}" ${more}>${body}<div class="actions"><button>${cta}</button></div></form>`;
const details=(name,content)=>`<details><summary>${name}</summary>${content}</details>`;
const rating=k=>`<fieldset><legend>${names[k]}</legend><div class="rating">${[5,4,3,2,1].map(x=>`<label><input type="radio" name="${k}" value="${x}" required aria-label="${x} ดาว"><span aria-hidden="true">★</span></label>`).join('')}</div></fieldset>`;
const evaluate=(j,stage)=>details(stage==='service'?'ให้คะแนนหลังรับรายงาน':'ประเมินความถูกต้องหลังรับสินค้า',form('review',
 '<p>1 ดาว = ควรปรับปรุงมาก · 5 ดาว = ดีมาก</p>'+(stage==='service'?['fair','detail','time','communication'].map(rating).join(''):rating('accuracy')+'<label><input type="checkbox" name="transit"> พบความเสียหายที่อาจเกิดระหว่างขนส่ง</label><p>โปรดแยกความเสียหายระหว่างขนส่งออกจากความถูกต้องของรายงาน ณ เวลาตรวจ</p>')+
 note('ความคิดเห็นเพิ่มเติม','comment',800,false)+attach,'ส่งรีวิวให้ตรวจสอบ',j.id,`data-stage="${stage}"`));
const score=p=>`<div class="stars">★ ${p.avg==null?'ยังไม่มีคะแนน':Number(p.avg).toFixed(2)+' / 5'}</div><p>${p.count} งานที่มีรีวิว · หลังรับสินค้า ${p.receipts} รายการ</p>${p.receipts?`<p>ความถูกต้อง ${Number(p.accuracy).toFixed(2)} / 5</p>`:''}<span class="pill">${esc(p.level)}</span>`;
function review(r,worker=false,admin=false){
 const scores={...r.service,...(r.accuracy?{accuracy:r.accuracy}:{})};
 let s=`<div class="case"><strong>${labels[r.state]}</strong><small>${date(r.updated)}</small>${Object.entries(scores).map(([k,v])=>`<div>${names[k]} · ${v}/5</div>`).join('')}
 ${r.comment?`<blockquote>${esc(r.comment)}</blockquote>`:''}${r.followup?`<blockquote>หลังรับสินค้า · ${esc(r.followup)}</blockquote>`:''}
 ${r.transit?'<p class="alert">อาจมีความเสียหายระหว่างขนส่ง</p>':''}${r.reply?`<p>ผู้ตรวจชี้แจง · ${esc(r.reply)}</p>`:''}
 ${r.appeal?`<p>อุทธรณ์ · ${esc(r.appeal)}</p>`:''}${r.decision?`<p>เหตุผลจากส่วนกลาง · ${esc(r.decision)}</p>`:''}`;
 if(worker){
  if(!r.reply)s+=details('ตอบรีวิว',form('response',note('คำชี้แจง','note',800),'ส่งคำชี้แจง',r.id));
  if(!r.appeal&&r.state!=='excluded')s+=details('ยื่นอุทธรณ์',form('response',note('เหตุผลที่ขอให้ตรวจสอบ','note',800)+attach,'ยื่นอุทธรณ์และพักคะแนน',r.id,'data-appeal="yes"'));
 }
 if(admin){
  s+=r.flags.map(f=>`<span class="alert">${labels[f]}</span>`).join('');
  s+=r.media.map(k=>`<button class="soft" type="button" data-file="${r.id}/${k}">ดูหลักฐาน · ${labels[k]}</button>`).join('');
  if(r.history)s+=details('ประวัติการพิจารณา',r.history.map(h=>`<p>${date(h.at)} · ${labels[h.event]} ${esc(h.note)}</p>`).join(''));
  if(['pending','disputed'].includes(r.state))s+=form('decision','<label>ผลการพิจารณา<select name="state" required><option value="">เลือกหลังตรวจหลักฐาน</option><option value="approved">นับคะแนน</option><option value="excluded">ไม่นับคะแนน</option></select></label>'+note('เหตุผลที่แจ้งแก่คู่กรณี'),'ยืนยันผล',r.id,`data-updated="${esc(r.updated)}"`);
 }
 return s+'</div>';
}
function itemRow(){
 return `<fieldset class="case" data-row><legend>สินค้าในชุด</legend>
 <div class="grid">${input('name','ชื่อสินค้า',90)}${input('quantity','จำนวนและหน่วย',60)}${input('shop','ร้านค้า / แผง / เลขที่สั่งซื้อ',100)}</div>
 ${input('criteria','เกณฑ์ตรวจ เช่น ขนาด ความสด น้ำหนัก',240)}
 <button type="button" class="soft" data-remove>ลบรายการ</button></fieldset>`;
}
function requestSet(){
 return `<h2>ตรวจสินค้ารวมก่อนขึ้นรถ</h2><div class="panel"><p>สำหรับร้านอาหารและผู้ซื้อที่สั่งหลายแผง ให้นำสินค้ามารวมที่จุดขึ้นรถเดียวกัน ผู้ตรวจคนเดียวตรวจแยกทุกรายการแล้วสรุปเป็นรายงานเดียว</p><div class="stats">ค่าตรวจ 200 หรือ 300 บาทต่อชุด ตามปริมาณงานและความซับซ้อน ส่วนกลางเสนอราคาให้ยืนยันก่อนมอบหมายงาน ${enabled?'ชำระหลังส่งรายงาน':'ยังไม่เปิดรับชำระออนไลน์'}</div>`+
 form('bundle',input('place','ตลาด จังหวัด และจุดรวมสินค้าก่อนขึ้นรถ',180)+
 '<label>กำหนดขึ้นรถ (เวลาประเทศไทย)<input type="datetime-local" name="loading" required></label>'+
 '<div id="lines">'+itemRow()+itemRow()+'</div><p><button type="button" class="soft" data-add>+ เพิ่มสินค้าอีกชนิด</button></p>','ขอราคาตรวจทั้งชุด')+'</div>';
}
function bundle(j){
 const b=j.bundle;
 if(!b)return '';
 const late=Date.parse(b.loading_at)<=Date.now();
 let html=`<div class="stats"><strong>ขึ้นรถ ${date(b.loading_at)} น. · ${b.items.length} รายการ</strong><br>
 ${b.quote?b.quote+' บาทต่อชุด':'รอเสนอราคา 200 หรือ 300 บาทต่อชุด'} · ${b.decision==='accepted'?'ยืนยันราคาแล้ว':b.decision==='declined'?'ไม่รับราคา · ปิดคำขอ':late?'เลยกำหนดขึ้นรถ':b.quote?'รอผู้ซื้อยืนยัน':'รอส่วนกลาง'}</div>`;
 html+=b.items.map((a,i)=>{
  const f=b.findings?.[i];
  return `<div class="case"><strong>${i+1}. ${esc(a.name)} · ${esc(a.quantity)}</strong>
   <p>${esc(a.shop)} · ${esc(a.criteria)}</p>${f?`<b>${labels[f.result]}</b> · ${esc(f.note)}`:''}</div>`
 }).join('');
 if(!b.decision&&!late){
  if(ops()&&!b.quote)html+=form('quote','<label>ค่าบริการรวมทั้งชุด<select name="quote" required><option value="">เลือกตามภาระงาน</option><option value="200">200 บาท</option><option value="300">300 บาท</option></select></label>','เสนอราคาให้ผู้ซื้อ',j.id);
  if(!ops()&&j.requester&&b.quote)html+=form('accept',`<input type="hidden" name="quote" value="${b.quote}"><label>ตอบรับราคา<select required name="choice"><option value="">กรุณาเลือก</option><option value="accepted">ยืนยัน ${b.quote} บาททั้งชุด</option><option value="declined">ไม่รับราคาและปิดคำขอ</option></select></label>`,'บันทึกคำตอบ',j.id);
 }
 return html;
}
function reportSet(j){
 return form('report',j.bundle.items.map((a,i)=>`<div data-result class="case"><label>${i+1}. ${esc(a.name)} · ${esc(a.shop)}
 <select name="result" required><option value="">เลือกผลตรวจ</option><option value="pass">ผ่าน</option><option value="note">มีข้อสังเกต</option><option value="fail">ไม่ผ่าน</option></select></label>
 ${input('note','ปริมาณที่ตรวจและคุณภาพจริง',400,2)}</div>`).join(''),'ส่งรายงานตรวจทั้งชุด',j.id,'data-bundle="yes"');
}
function job(j){
 return `<small>${j.source==='rice'?'ระบบตรวจข้าว':'ตลาดค้าส่ง'} · ${labels[j.role]||''} · ${j.id.slice(0,8)}</small><h3>${esc(j.item)}</h3>
 <p>${esc(j.place)} · ${esc(j.label||(j.bundle?'ตรวจรวมชุด':null)||((j.worker||j.inspector||j.completed)?'มีผู้ตรวจแล้ว':'รอส่วนกลางจัดผู้ตรวจ'))}</p>
 ${bundle(j)}${j.completed?`<span class="pill">${esc(labels[String(j.result).toLowerCase()]||j.result)} · ${date(j.completed)}</span><blockquote>${esc(j.report)}</blockquote>`:''}`;
}
function charge(f){
 if(!f)return '';
 const summary=`<h3>ค่าตรวจ ${f.amount} บาท</h3>`;
 if(f.paid_at)return summary+'ยืนยันรับเงินแล้ว · '+date(f.paid_at);
 if(f.reference)return summary+'กำลังตรวจยอด · '+esc(f.reference)+' กรุณาอย่าโอนซ้ำ';
 if(!f.qr)return summary+'โปรดติดต่อส่วนกลางก่อนโอน';
 return summary+`<div>${esc(f.note)}<p>สแกนพร้อมเพย์ · ${esc(f.payee)} ${esc(f.mask)}<br>ตรวจชื่อผู้รับและยอดก่อนโอน หากโอนแล้วไม่ต้องโอนซ้ำ</p>${f.qr}</div>`+
 form('notify',input('ref','เลขอ้างอิงธนาคาร',80,6),'แจ้งยอดโอน',f.job);
}
function finance(list){
 return '<h2>ตรวจยอดค่าตรวจสินค้า</h2>'+ (list.map(f=>`<article><small>${esc(f.id)}</small><h3>${esc(f.item)} · ${f.amount} บาท</h3>
 <p>ผู้รับ ${esc(f.payee)}</p>${f.paid_at?'รับเงินแล้ว · '+date(f.paid_at):!f.reference?'รอแจ้งโอน':
 `<p>ผู้ชำระแจ้ง ${esc(f.reference)} · ตรวจเทียบกับยอดเข้าจริงในบัญชีบริษัท</p>`+
 form('fees',input('ref','เลขอ้างอิงธนาคาร',80,6)+input('amount','ยอดเข้าจริง (บาท)',10)+'<label><input type="checkbox" name="received" required> ตรวจบัญชีแล้ว ได้รับเงินครบถ้วน</label>','ยืนยันยอด',f.id)+
 details('ขอแก้ข้อมูล',form('fees',note('เหตุผลที่ขอตรวจใหม่'),'ส่งกลับ',f.id,'data-reject="yes"'))}</article>`).join('')||'<p>ยังไม่มีรายการเรียกเก็บ</p>');
}
function availability(r){
 if(!r)return '';
 const on=Date.parse(r.ready_until)>Date.now();
 return `<div class="panel"><h3>${on?'พร้อมรับงานถึง '+date(r.ready_until):'พักรับงานอัตโนมัติ'}</h3>
 <p>${esc(r.markets.join(', '))} · ${esc(r.skills.join(', '))}</p>
 ${form('availability','',on?'พักรับงาน':'พร้อมรับงาน 8 ชั่วโมง','','data-on="'+(!on)+'"')}</div>`;
}
function mine(d){
 return '<h2>งานของฉันและรีวิว</h2>'+availability(d.roster)+ (d.tasks.some(j=>j.worker)?`<div class="stats">คะแนนของฉัน${score(d.profile)}</div>`:'')+
 (d.tasks.map(j=>{
  const reviews=d.reviews.filter(r=>r.job===j.id),r=reviews.find(v=>v.mine);
  let s=job(j)+charge(d.fees?.find(f=>f.job===j.id))+reviews.map(v=>review(v,j.worker)).join('');
  if(j.worker&&!j.completed)s+=details('ไม่สะดวกตรวจหรือมีผลประโยชน์ทับซ้อน',form('pass','','คืนงานเพื่อจัดผู้ตรวจใหม่',j.id));
  if(j.worker&&!j.completed&&j.bundle)s+=reportSet(j);
  if(j.worker&&!j.completed&&!j.bundle)s+=form('report','<label>ผลตรวจ<select name="result" required><option value="">เลือกผลตรวจ</option><option value="pass">ผ่าน</option><option value="note">มีข้อสังเกต</option><option value="fail">ไม่ผ่าน</option></select></label>'+note('ผลตรวจ เลขล็อต จำนวนตัวอย่าง วิธีตรวจ และข้อจำกัด (อย่างน้อย 10 ตัวอักษร)','report',1800),'ส่งรายงาน',j.id);
  if(j.completed&&!j.worker&&!['disputed','excluded'].includes(r?.state)){
   if(j.requester&&!r?.service)s+=evaluate(j,'service');
   if(j.received&&!r?.accuracy)s+=evaluate(j,'receipt');
   if(j.role==='buyer'&&!j.received)s+='<p>ขั้นที่ 2 จะเปิดเมื่อเจ้าหน้าที่ตรวจหลักฐานการรับสินค้าแล้ว</p>';
  }
  return `<article>${s}</article>`;
 }).join('')||'<div class="panel">ยังไม่มีงานตรวจในบัญชีนี้ <a href="#request">ขอตรวจสินค้า →</a></div>');
}
function areas(d){
 return details('กำหนดพื้นที่และความชำนาญสำหรับจัดงานอัตโนมัติ', '<p>ระบุชื่อพื้นที่และชื่อสินค้าที่ตรงกับงาน คั่นด้วยจุลภาค เมื่อแก้ไขแล้วผู้ตรวจต้องเปิดพร้อมรับงานอีกครั้ง</p>'+d.people.map(p=>{
  const r=d.roster?.find(x=>x.member===p.member);
  return `<div class="case"><b>${esc(p.label)}</b> · ${esc(p.specialty)}
  ${form('roster',`<label>พื้นที่ เช่น ตลาดไท, ตลาดสี่มุมเมือง<input required name="markets" value="${esc(r?.markets.join(', '))}"></label>
  <label>สินค้า เช่น กุ้ง, ปลา, หมึก<input required name="skills" value="${esc(r?.skills.join(', '))}"></label>`,'บันทึกขอบเขต',p.member)}</div>`;
 }).join(''));
}
function manage(d){
 const code=input('code','เลขสมาชิก AgroLink',64);
 return '<h2>ส่วนกลาง · ตรวจสอบรีวิว</h2>'+d.reviews.map(r=>`<article><h3>${esc(r.item)} · ${esc(r.label)}</h3><p>${esc(r.result)} · ${esc(r.report)}</p>${review(r,false,true)}</article>`).join('')+
 details('ขึ้นทะเบียนผู้ตรวจที่ตรวจคุณสมบัติแล้ว',form('inspector',code+input('label','ชื่อที่อนุญาตให้แสดงต่อสาธารณะ',90)+input('specialty','ตลาดและประเภทสินค้าที่ชำนาญ',150),'บันทึกผู้ตรวจ'))+
 areas(d)+'<h2>งานตรวจและสิทธิ์หลังรับสินค้า</h2>'+d.jobs.map(j=>`<article>${job(j)}${!j.inspector&&(!j.bundle||j.bundle.decision==='accepted'&&Date.parse(j.bundle.loading_at)>Date.now())?form('assign',`<label>เลือกผู้ตรวจตามพื้นที่และความชำนาญ<select name="inspector" required><option value="">เลือกผู้ตรวจ</option>${d.people.filter(i=>i.active&&i.member!==j.requester).map(i=>`<option value="${i.member}">${esc(i.label)} · ${esc(i.specialty)} · ${i.rated?i.avg:'รอจัดระดับ'}</option>`).join('')}</select></label>`,'มอบหมายงาน',j.id):''}
 ${j.completed?details('ยืนยันผู้ซื้อที่ได้รับสินค้าจริง',form('receipt',code+input('ref','เลขอ้างอิงใบรับสินค้าที่ตรวจสอบแล้ว',120,4),'เปิดสิทธิ์ประเมินผลหลังรับสินค้า',j.id)):''}</article>`).join('');
}
let version=0,urls=[];
async function render(){
 const v=++version;urls.forEach(u=>URL.revokeObjectURL(u));urls=[];
 const tab=['#fees','#admin','#jobs','#request','#bundle'].includes(location.hash)?location.hash:'#profiles';
 document.querySelectorAll('.tabs a').forEach(a=>a.classList.toggle('on',a.hash===tab));
 account.hidden=ops()||!account.options.length;
 box.textContent='กำลังโหลด…';msg('');
 try{
  let html='';
  if(['#request','#bundle','#jobs'].includes(tab)){
   try{enabled=(await fetch(API_BASE+'/inspections/pricing',{cache:'no-store'}).then(r=>r.json())).enabled===true}catch{enabled=false}
   if(v!==version)return;
  }
  if(tab==='#profiles'){
   const d=await api('/profiles');
   html='<h2>ผู้ตรวจสอบและคะแนนจากงานจริง</h2><div class="cards">'+(d.map(p=>`<article><h3>${esc(p.label)}</h3><p>${esc(p.specialty)}</p>${score(p)}</article>`).join('')||'<div class="panel">ยังไม่มีผู้ตรวจที่ขึ้นทะเบียนแสดงโปรไฟล์</div>')+'</div>';
  }else if(!token())html=ops()?'<a href="/admin/index.html">เข้าสู่ระบบส่วนกลาง</a>':'<div class="panel"><a href="/login.html'+(tab==='#jobs'?'?next=inspection':'')+'">เข้าสู่ระบบ</a> หรือ <a href="/signup.html">สมัครสมาชิก</a> เพื่อเปิดใบงานและรีวิว</div>';
  else if(tab==='#fees')html=finance(await api('/fees'));
  else if(tab==='#bundle')html=requestSet();
  else if(tab==='#request')html='<h2>ขอตรวจสินค้าที่ตลาดค้าส่ง</h2><div class="panel"><p>ค่าตรวจ 100 บาทต่อรายการ ระบบค้นหาผู้ตรวจที่พร้อมในพื้นที่ หากไม่พบส่วนกลางจะช่วยจัดให้ · '+(enabled?'ชำระหลังส่งรายงาน':'ยังไม่เปิดรับชำระเงินจริง')+'</p>'+form('request','<label>ผู้เรียกตรวจ<select name="role"><option value="buyer">ผู้ซื้อ</option><option value="seller">ผู้ขาย</option><option value="stall">เจ้าของแผงรับฝากขาย</option></select></label>'+input('item','สินค้า เลขล็อต และปริมาณ',160)+input('place','ชื่อตลาด จังหวัด อาคาร และแผงค้า',180),'ส่งคำขอตรวจ')+'</div>';
  else html=ops()?manage(await api('')):mine(await api('/me'));
  if(v===version){box.innerHTML=html;fillDraft()}
 }catch(e){if(v===version)box.textContent=e.message}
}
box.onsubmit=async e=>{
 e.preventDefault();
 const f=e.target,d=f.dataset,b=Object.fromEntries(new FormData(f)),v=version;
 const submit=f.querySelector('button');submit.disabled=true;
 try{
  if(d.action==='request'&&enabled){
   if(!confirm('ยืนยันค่าตรวจ 100 บาท ชำระหลังผู้ตรวจส่งรายงาน?'))return;
   b.consent=100;
  }
  if(d.action==='accept'&&b.choice==='accepted'&&enabled){
   if(!confirm('ยืนยันค่าตรวจทั้งชุด '+b.quote+' บาท ชำระหลังได้รับรายงาน?'))return;
   b.consent=Number(b.quote);
  }
  if(d.action==='roster')b.member=d.key;
  if(d.action==='availability')b.on=d.on==='true';
  if(d.action==='fees'){b.received=b.received==='on';b.amount=Number(b.amount);b.reject=!!d.reject}
  if(['fees','pass','notify','roster','accept','quote','report','decision','review','response','receipt','assign','inspector'].includes(d.action)&&!confirm('ยืนยันข้อมูลที่กรอกและส่งเข้าระบบ?'))return;
  if(d.action==='bundle'){
   b.items=Array.from(f.querySelectorAll('[data-row]'),row=>Object.fromEntries(Array.from(row.querySelectorAll('input'),el=>[el.name,el.value])));
   if(b.items.length<2)throw Error(errors.items);
   b.loading+=':00+07:00';
   for(const key of ['name','shop','quantity','criteria'])delete b[key];
  }
  if(b.quote)b.quote=Number(b.quote);
  if(d.bundle){
   b.findings=Array.from(f.querySelectorAll('[data-result]'),(el,index)=>({index,result:el.querySelector('select').value,note:el.querySelector('input').value}));
   delete b.note;delete b.result;
  }
  if(d.key)b[['decision','response'].includes(d.action)?'id':'job']=d.key;
  if(d.updated)b.updated=d.updated;
  if(d.stage)b.stage=d.stage;
  if(d.appeal)b.appeal=true;
  if(b.transit)b.transit=true;
  for(const k in names)if(b[k])b[k]=Number(b[k]);
  if(b.file?.size){
   const file=b.file;
   if(file.size>3000000||!['image/jpeg','video/mp4'].includes(file.type))throw Error(errors.file);
   const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(Error(errors.file));r.readAsDataURL(file)});
   b.file={data,mime:file.type};
  }else delete b.file;
  if(v!==version)return;
  await api('/'+d.action,b);
  if(v!==version)return;
  if(['bundle','request'].includes(d.action)){draft=null;sessionStorage.removeItem('agrolink_qc_draft');location.hash='jobs';return}
  await render();msg('บันทึกเรียบร้อยแล้ว');window.scrollTo(0,0);
 }catch(e){msg(e.message);$('msg').scrollIntoView()}finally{submit.disabled=false}
};
box.onclick=async e=>{
 if(e.target.closest('[data-add]')){
  if($('lines').children.length>=100)return msg('รองรับสูงสุด 100 รายการต่อชุด');
  $('lines').insertAdjacentHTML('beforeend',itemRow());$('lines').lastElementChild.querySelector('input').focus();return
 }
 if(e.target.closest('[data-remove]')){
  if($('lines').children.length<=2)return msg(errors.items);
  e.target.closest('[data-row]').remove();return
 }
 const button=e.target.closest('[data-file]');if(!button||!ops())return;
 try{
  const blob=await api('/file/'+button.dataset.file,null,true);
  if(!button.isConnected)return;
  const element=document.createElement(blob.type==='video/mp4'?'video':'img');element.controls=true;
  element.src=URL.createObjectURL(blob);urls.push(element.src);button.replaceWith(element);
 }catch(e){msg(e.message)}
};
account.onchange=render;window.onhashchange=render;render();
})();