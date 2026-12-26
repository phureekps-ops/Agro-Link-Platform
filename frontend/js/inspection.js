(()=>{
'use strict';
const $=id=>document.getElementById(id),box=$('content'),account=$('account');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={fair:'ความซื่อสัตย์และเป็นกลาง',detail:'ความละเอียดในการตรวจ',time:'ความรวดเร็วและตรงต่อเวลา',communication:'การสื่อสารและบริการ',accuracy:'ผลตรวจตรงกับสินค้าจริงเพียงใด'};
const labels={buyer:'ผู้ซื้อ',seller:'ผู้ขาย',stall:'เจ้าของแผงรับฝากขาย',supplier:'ผู้ขาย',pending:'รอตรวจรีวิว',approved:'นำคะแนนมาคำนวณแล้ว',excluded:'ไม่นับคะแนน',disputed:'อยู่ระหว่างอุทธรณ์',pass:'ผ่าน',note:'มีข้อสังเกต',fail:'ไม่ผ่าน',transport:'อาจเสียหายจากการขนส่ง',low:'พบคะแนนต่ำ',conflict:'ผลตรวจสินค้าไม่ผ่าน',repeat:'คู่เดิมรีวิวหลายงาน',service:'หลังรับรายงาน',receipt:'หลังรับสินค้า',appeal:'อุทธรณ์',reply:'ชี้แจง'};
const errors={denied:'บัญชีนี้ไม่มีสิทธิ์ดำเนินการ หรือเป็นบัญชีสาธิต',duplicate:'มีข้อมูลรายการนี้แล้ว กรุณาเปิดงานใหม่อีกครั้ง',unknown_member:'ไม่พบเลขสมาชิกที่ใช้งานได้',assignment:'มอบหมายไม่ได้ กรุณาตรวจสอบผู้ตรวจและเจ้าของงาน',file:'ใช้ภาพ JPEG หรือคลิป MP4 ไม่เกิน 3 MB',changed:'ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่',invalid:'กรุณาตรวจสอบข้อมูลที่กรอก',under_review:'รอการพิจารณาอุทธรณ์ก่อน'};
const date=x=>new Date(x).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
const ops=()=>location.hash==='#admin';
const token=()=>JSON.parse(localStorage.getItem(ops()?'agrolink_admin_session':account.value)||'{}').access_token;
const msg=s=>{$('msg').textContent=s};
for(const k of Object.keys(localStorage)){
 if(!/^agrolink_[a-z_]+_session$/.test(k)||k==='agrolink_admin_session'||k.includes('demo'))continue;
 try{
  const s=JSON.parse(localStorage[k]),p=JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  if(['member','farmer','organization'].includes(p.subjectType)&&p.exp*1000>Date.now())account.add(new Option(s.display_name||s.org_name||k.split('_')[1],k));
 }catch{}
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
function job(j){
 return `<small>${j.source==='rice'?'ระบบตรวจข้าว':'ตลาดค้าส่ง'} · ${labels[j.role]||''} · ${j.id.slice(0,8)}</small><h3>${esc(j.item)}</h3>
 <p>${esc(j.place)} · ${esc(j.label||((j.worker||j.inspector||j.completed)?'มีผู้ตรวจแล้ว':'รอส่วนกลางจัดผู้ตรวจ'))}</p>
 ${j.completed?`<span class="pill">${esc(labels[String(j.result).toLowerCase()]||j.result)} · ${date(j.completed)}</span><blockquote>${esc(j.report)}</blockquote>`:''}`;
}
function mine(d){
 return '<h2>งานของฉันและรีวิว</h2>'+ (d.tasks.some(j=>j.worker)?`<div class="stats">คะแนนของฉัน${score(d.profile)}</div>`:'')+
 (d.tasks.map(j=>{
  const reviews=d.reviews.filter(r=>r.job===j.id),r=reviews.find(v=>v.mine);
  let s=job(j)+reviews.map(v=>review(v,j.worker)).join('');
  if(j.worker&&!j.completed)s+=form('report','<label>ผลตรวจ<select name="result" required><option value="">เลือกผลตรวจ</option><option value="pass">ผ่าน</option><option value="note">มีข้อสังเกต</option><option value="fail">ไม่ผ่าน</option></select></label>'+note('ผลตรวจ เลขล็อต จำนวนตัวอย่าง วิธีตรวจ และข้อจำกัด (อย่างน้อย 10 ตัวอักษร)','report',1800),'ส่งรายงาน',j.id);
  if(j.completed&&!j.worker&&!['disputed','excluded'].includes(r?.state)){
   if(j.requester&&!r?.service)s+=evaluate(j,'service');
   if(j.received&&!r?.accuracy)s+=evaluate(j,'receipt');
   if(j.role==='buyer'&&!j.received)s+='<p>ขั้นที่ 2 จะเปิดเมื่อเจ้าหน้าที่ตรวจหลักฐานการรับสินค้าแล้ว</p>';
  }
  return `<article>${s}</article>`;
 }).join('')||'<div class="panel">ยังไม่มีงานตรวจในบัญชีนี้ <a href="#request">ขอตรวจสินค้า →</a></div>');
}
function manage(d){
 const code=input('code','เลขสมาชิก AgroLink',64);
 return '<h2>ส่วนกลาง · ตรวจสอบรีวิว</h2>'+d.reviews.map(r=>`<article><h3>${esc(r.item)} · ${esc(r.label)}</h3><p>${esc(r.result)} · ${esc(r.report)}</p>${review(r,false,true)}</article>`).join('')+
 details('ขึ้นทะเบียนผู้ตรวจที่ตรวจคุณสมบัติแล้ว',form('inspector',code+input('label','ชื่อที่อนุญาตให้แสดงต่อสาธารณะ',90)+input('specialty','ตลาดและประเภทสินค้าที่ชำนาญ',150),'บันทึกผู้ตรวจ'))+
 '<h2>งานตรวจและสิทธิ์หลังรับสินค้า</h2>'+d.jobs.map(j=>`<article>${job(j)}${!j.inspector?form('assign',`<label>เลือกผู้ตรวจตามพื้นที่และความชำนาญ<select name="inspector" required><option value="">เลือกผู้ตรวจ</option>${d.people.filter(i=>i.active&&i.member!==j.requester).map(i=>`<option value="${i.member}">${esc(i.label)} · ${esc(i.specialty)} · ${i.rated?i.avg:'รอจัดระดับ'}</option>`).join('')}</select></label>`,'มอบหมายงาน',j.id):''}
 ${j.completed?details('ยืนยันผู้ซื้อที่ได้รับสินค้าจริง',form('receipt',code+input('ref','เลขอ้างอิงใบรับสินค้าที่ตรวจสอบแล้ว',120,4),'เปิดสิทธิ์ประเมินผลหลังรับสินค้า',j.id)):''}</article>`).join('');
}
let version=0,urls=[];
async function render(){
 const v=++version;urls.forEach(u=>URL.revokeObjectURL(u));urls=[];
 const tab=['#admin','#jobs','#request'].includes(location.hash)?location.hash:'#profiles';
 document.querySelectorAll('.tabs a').forEach(a=>a.classList.toggle('on',a.hash===tab));
 account.hidden=ops()||!account.options.length;
 box.textContent='กำลังโหลด…';msg('');
 try{
  let html='';
  if(tab==='#profiles'){
   const d=await api('/profiles');
   html='<h2>ผู้ตรวจสอบและคะแนนจากงานจริง</h2><div class="cards">'+(d.map(p=>`<article><h3>${esc(p.label)}</h3><p>${esc(p.specialty)}</p>${score(p)}</article>`).join('')||'<div class="panel">ยังไม่มีผู้ตรวจที่ขึ้นทะเบียนแสดงโปรไฟล์</div>')+'</div>';
  }else if(!token())html=ops()?'<a href="/admin/index.html">เข้าสู่ระบบส่วนกลาง</a>':'<div class="panel"><a href="/login.html">เข้าสู่ระบบ</a> หรือ <a href="/signup.html">สมัครสมาชิก</a> เพื่อเปิดใบงานและรีวิว</div>';
  else if(tab==='#request')html='<h2>ขอตรวจสินค้าที่ตลาดค้าส่ง</h2><div class="panel"><p>ส่งคำขอให้ส่วนกลางตรวจสอบพื้นที่และยืนยันผู้ตรวจ ขั้นตอนนี้ยังไม่เรียกเก็บเงิน</p>'+form('request','<label>ผู้เรียกตรวจ<select name="role"><option value="buyer">ผู้ซื้อ</option><option value="seller">ผู้ขาย</option><option value="stall">เจ้าของแผงรับฝากขาย</option></select></label>'+input('item','สินค้า เลขล็อต และปริมาณ',160)+input('place','ชื่อตลาด จังหวัด อาคาร และแผงค้า',180),'ส่งคำขอตรวจ')+'</div>';
  else html=ops()?manage(await api('')):mine(await api('/me'));
  if(v===version)box.innerHTML=html;
 }catch(e){if(v===version)box.textContent=e.message}
}
box.onsubmit=async e=>{
 e.preventDefault();
 const f=e.target,d=f.dataset,b=Object.fromEntries(new FormData(f)),v=version;
 const submit=f.querySelector('button');submit.disabled=true;
 try{
  if(['report','decision','review','response','receipt','assign','inspector'].includes(d.action)&&!confirm('ยืนยันข้อมูลที่กรอกและส่งเข้าระบบ?'))return;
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
  if(d.action==='request'){location.hash='jobs';return}
  await render();msg('บันทึกเรียบร้อยแล้ว');window.scrollTo(0,0);
 }catch(e){msg(e.message);$('msg').scrollIntoView()}finally{submit.disabled=false}
};
box.onclick=async e=>{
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