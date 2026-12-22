'use strict';
const $=id=>document.getElementById(id), esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const admin=new URLSearchParams(location.search).get('admin')==='1';
const api='https://agrolink-backend-vhv6.onrender.com/nextgen77';
const login='<a class="cta" href="/register-provider.html?type=ProvincialAgent">สมัครเป็นพันธมิตรจังหวัด</a> <a href="/login.html?next=academy">เข้าสู่ระบบสมาชิก</a>';
const date=x=>new Date(x).toLocaleDateString('th-TH',{timeZone:'Asia/Bangkok',year:'numeric',month:'long',day:'numeric'});
let token,course={lessons:preview,state:{done:0}},member=false,active=0,page=0;
try{token=JSON.parse(admin?localStorage.getItem('agrolink_admin_session'):sessionStorage.getItem('ng77_login'))?.access_token}catch{}
if(matchMedia('(max-width:820px)').matches)$('syllabus').open=false;
async function request(data){
 const res=await fetch(api+(admin?'/report?page='+page:'/study'),{method:admin?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:admin?undefined:JSON.stringify(data),cache:'no-store'});
 if(!res.ok)throw Error([401,403].includes(res.status)?'บัญชีนี้ไม่มีสิทธิ์หรือหมดเวลาใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง':res.status===409?'ผลการเรียนมีการเปลี่ยนแปลง กรุณาโหลดหน้าใหม่':'ยังบันทึกหรืออ่านข้อมูลไม่ได้ กรุณาลองอีกครั้ง');
 return res.json();
}
function leave(){sessionStorage.removeItem('ng77_login');location.replace('/nextgen77/academy/')}
function menu(){
 const s=course.state;
 $('account').innerHTML=member?esc(s.learner)+' <button class="soft" id="leave">ออกจากห้องเรียน</button>':login;
 if(member)$('leave').onclick=leave;
 $('meter').innerHTML=(member?'ผ่านแล้ว '+s.done+' / 12 บท':'ทดลองเรียน 2 บท')+'<progress max="12" value="'+s.done+'"></progress>'+(member?(s.certificate?'ผ่านหลักสูตรแล้ว':'บันทึกผลในบัญชีนี้'):'เข้าสู่ระบบเพื่อบันทึกผล');
 $('list').innerHTML=[...titles,'สอบปลายหลักสูตร'].map((name,i)=>'<button data-to="'+i+'" aria-current="'+(active===i)+'"><i>'+(i<s.done||i===12&&s.certificate?'✓':i===12?'→':String(i+1).padStart(2,'0'))+'</i>'+esc(name)+'</button>').join('');
}
function go(i){return '<button data-to="'+i+'">'+(i===12?'ไปหน้าสอบ':i===13?'ดูใบรับรอง':'ไปบทที่ '+(i+1))+' →</button>'}
function question(item,i){return '<fieldset><legend>'+(i+1)+'. '+esc(item.q)+'</legend>'+item.options.map((x,j)=>'<label><input type="radio" name="q'+i+'" required value="'+j+'">'+esc(x)+'</label>').join('')+'</fieldset>'}
function form(items){return '<form id="quiz">'+items.map(question).join('')+'<button type="submit">'+(active===12?'ส่งข้อสอบทั้ง 12 ข้อ':'ตรวจคำตอบ')+'</button></form><div id="result" aria-live="polite"></div>'}
function lesson(i){
 const item=course.lessons[i];
 if(!item)return '<h2>'+esc(titles[i])+'</h2><p>บทที่ 3–12 สำหรับสมาชิก เข้าสู่ระบบเพื่อเรียนต่อและเก็บคะแนนตั้งแต่บทแรก</p>'+login;
 const src='/assets/video/'+item.video+'.mp4';
 return '<small>บทที่ '+(i+1)+' / 12</small><h2>'+esc(item.name)+'</h2><p>'+esc(item.goal)+'</p><video controls playsinline preload="none" poster="/assets/home/field.webp" aria-label="วิดีโอประกอบบทเรียน" src="'+src+'"></video><a class="note" href="'+src+'" target="_blank" rel="noopener">เปิดวิดีโอแยกหน้าต่าง ↗</a><ol>'+item.steps.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ol><div class="box"><b>ฝึกจากสถานการณ์จริง</b>'+esc(item.practice)+'</div><div class="row"><button class="soft" id="print">พิมพ์เอกสารบทเรียน / PDF</button>'+(i===10?'<a href="/nextgen77/#calculator" target="_blank" rel="noopener">เปิดเครื่องคำนวณ ↗</a>':'')+'</div><hr><h3>ทดสอบท้ายบท</h3>'+(member&&i>course.state.done?'<p>ทำแบบทดสอบตามลำดับเพื่อบันทึกผล</p>'+go(course.state.done):form([item]))+(!member?'<p class="note">ผลทดลองจะหายเมื่อปิดหรือโหลดหน้าใหม่ เข้าสู่ระบบแล้วทำแบบทดสอบเพื่อบันทึกคะแนน</p>':'');
}
function exam(){
 const s=course.state;
 if(s.certificate)return '<section id="cert"><small>AGROLINK &nbsp; / &nbsp; NEXTGEN77 PARTNER ACADEMY</small><h2>ใบรับรองการผ่านหลักสูตร</h2><p>ขอมอบให้แก่</p><strong>'+esc(s.learner)+'</strong><p>ผ่านการเรียนหลักสูตรพันธมิตรจังหวัดครบ 12 บท<br>ผลสอบ '+s.score+' / 12 คะแนน</p><p>ออกเมื่อ '+date(s.issued)+'</p><div class="note">เลขที่ '+esc(s.certificate)+'<br>รับรองผลการเรียนเท่านั้น การแต่งตั้งพันธมิตรต้องผ่านการพิจารณาแยกต่างหาก</div></section><div class="row"><button id="print">พิมพ์ใบรับรอง / บันทึก PDF</button></div>';
 return '<h2>ทดสอบความพร้อมเป็นพันธมิตรจังหวัด</h2><p>ข้อสอบ 12 ข้อ ผ่านเมื่อได้อย่างน้อย 80% (10 ข้อ) สอบซ้ำได้หากยังไม่ผ่าน</p>'+(s.attempts?'<div class="box">คะแนนล่าสุด '+s.score+'/12 · ยังไม่ผ่าน ทบทวนเนื้อหาแล้วลองสอบอีกครั้ง</div>':'')+(!member?'<p>เข้าสู่ระบบและผ่านแบบทดสอบท้ายบทครบทั้ง 12 บทก่อนสอบ</p>'+login:!course.exam?'<p>เหลืออีก '+(12-s.done)+' บทก่อนสอบ</p>'+go(s.done):form(course.exam));
}
function show(i,scroll=true){
 active=i;menu();$('view').innerHTML=i===12?exam():lesson(i);
 if($('print'))$('print').onclick=()=>window.print();
 if($('quiz'))$('quiz').onsubmit=submit;
 if(scroll){if(matchMedia('(max-width:820px)').matches)$('syllabus').open=false;$('view').focus();$('view').scrollIntoView()}
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button[data-to]');if(!b)return;
 const i=+b.dataset.to;history.replaceState(null,'','#'+(i===12?'exam':i+1));show(i);
});
async function submit(e){
 e.preventDefault();
 const f=e.currentTarget,i=active,answers=Array.from(new FormData(f).values(),Number);
 const button=f.querySelector('button');button.disabled=true;
 try{
  let correct;
  if(member){
   const data=await request(i===12?{action:'exam',answers}:{action:'quiz',lesson:i,answer:answers[0]});
   course=data;correct=data.correct;
  }else{correct=answers[0]===sampleKeys[i];if(correct&&i===course.state.done)course.state.done++}
  menu();
  if(!f.isConnected)return;
  if(i===12){show(12);return}
  $('result').innerHTML='<div class="box">'+(correct?'ตอบถูกแล้ว '+(!member&&i===1?login:go(i+1)):'ยังไม่ถูก ลองทบทวนกรณีศึกษาด้านบนแล้วเลือกใหม่')+'</div>';
  $('result').scrollIntoView({block:'nearest'});
 }catch(err){if(f.isConnected)$('result').textContent=err.message}finally{button.disabled=false}
}
async function report(){
 document.body.className='report';$('lead').textContent='รายงานสำหรับผู้ดูแลส่วนกลาง';$('account').innerHTML='<a href="/admin/dashboard.html">กลับหน้าผู้ดูแล</a>';
 if(!token){$('view').innerHTML='<a href="/admin/">เข้าสู่ระบบผู้ดูแล</a>';return}
 const {stats,rows}=await request();
 $('meter').textContent='เริ่มเรียน '+stats.total+' · ครบ 12 บท '+stats.finished+' · สอบผ่าน '+stats.passed;
 $('view').innerHTML='<h2>ความก้าวหน้ารายบัญชี</h2><div class="scroll"><table><thead><tr><th>ผู้เรียน</th><th>ประเภทบัญชี</th><th>บทที่ผ่าน</th><th>สอบ (ครั้ง)</th><th>คะแนน</th><th>อัปเดต</th><th>เลขใบรับรอง</th></tr></thead><tbody>'+rows.map(r=>'<tr>'+[r.learner,r.kind,r.done+'/12',r.attempts,r.score==null?'–':r.score+'/12',date(r.updated),r.certificate||'–'].map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div><div class="row">'+(page?'<button id="prev">ก่อนหน้า</button>':'')+' หน้า '+(page+1)+(stats.total>(page+1)*50?'<button id="next">ถัดไป</button>':'')+'</div>';
 for(const id of ['prev','next'])if($(id))$(id).onclick=()=>{page+=id==='prev'?-1:1;start()};
}
async function start(){
 $('alert').textContent='';
 try{
  if(admin)return await report();
  if(token){course=await request({action:'open'});member=true}
 }catch(err){
  $('alert').textContent=err.message;
  if(admin){$('view').innerHTML='<a href="/admin/index.html">เข้าสู่ระบบผู้ดูแล</a>';return}
 }
 const hash=location.hash.slice(1);
 show(hash==='exam'?12:/^([1-9]|1[0-2])$/.test(hash)?+hash-1:course.state.done,false);
}
start();
