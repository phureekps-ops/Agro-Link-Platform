'use strict';
const $=id=>document.getElementById(id), esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const admin=new URLSearchParams(location.search).get('admin')==='1';
const root=['localhost','127.0.0.1'].includes(location.hostname)?'http://localhost:4000':'https://agrolink-backend-vhv6.onrender.com',api=root+'/nextgen77';
const PB=20; // ข้อสอบคู่มือ 90 วัน เฉพาะ CEO จังหวัดและทีม (backend /agent/playbook/exam)
const MK=30; // บทเรียนเสริมตลาดสดประจำอำเภอ (market-lessons.js) ไม่นับในหลักสูตร ไม่เก็บคะแนน
const login='<a class="cta" href="/register-provider.html?type=ProvincialAgent">สมัครเป็น CEO จังหวัด</a> <a href="/login.html?next=academy">เข้าสู่ระบบสมาชิก</a>';
const date=x=>new Date(x).toLocaleDateString('th-TH',{timeZone:'Asia/Bangkok',year:'numeric',month:'long',day:'numeric'});
let token,course={lessons:preview,state:{done:0}},member=false,active=0,page=0;
try{token=JSON.parse(admin?localStorage.getItem('agrolink_admin_session'):sessionStorage.getItem('ng77_login'))?.access_token}catch{}
// มาจากพอร์ทัลพันธมิตร (#playbook) = ใช้การเข้าสู่ระบบของพอร์ทัลในแท็บนี้
if(!admin&&!token&&location.hash==='#playbook')try{const s=JSON.parse(localStorage.getItem('agrolink_agent_session'));if(s?.access_token){token=s.access_token;sessionStorage.setItem('ng77_login',JSON.stringify(s))}}catch{}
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
 $('list').innerHTML=[...titles,'สอบปลายหลักสูตร'].map((name,i)=>'<button data-to="'+i+'" aria-current="'+(active===i)+'"><i>'+(i<s.done||i===12&&s.certificate?'✓':i===12?'→':String(i+1).padStart(2,'0'))+'</i>'+esc(name)+'</button>').join('')+'<button data-to="'+PB+'" aria-current="'+(active===PB)+'"><i>90</i><span>ข้อสอบคู่มือ 90 วัน<br><span class="note">สำหรับ CEO จังหวัดและทีม</span></span></button><div class="part">บทเรียนเสริม: ตลาดสดประจำอำเภอ</div>'+MARKET_LESSONS.map((x,i)=>'<button data-to="'+(MK+i)+'" aria-current="'+(active===MK+i)+'"><i>'+String(i+1).padStart(2,'0')+'</i><span>'+esc(x.name)+'<br><span class="note">'+esc(x.who)+'</span></span></button>').join('');
}
function market(i){
 const x=MARKET_LESSONS[i];
 return '<small>บทเรียนเสริม '+(i+1)+' / '+MARKET_LESSONS.length+' · '+esc(x.who)+'</small><h2>'+esc(x.name)+'</h2><p>'+esc(x.goal)+'</p><ol>'+x.steps.map(s=>'<li>'+esc(s)+'</li>').join('')+'</ol><div class="box"><b>ฝึกจากสถานการณ์จริง</b>'+esc(x.practice)+'</div><div class="row"><a class="cta" href="'+x.to[0]+'">'+esc(x.to[1])+'</a><button class="soft" id="print">พิมพ์เอกสารบทเรียน / PDF</button></div><h3 style="margin-top:28px">ทบทวน</h3><form id="mkq">'+question(x,0)+'<button type="submit">ตรวจคำตอบ</button></form><div id="result" aria-live="polite"></div>';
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
 if(s.certificate)return '<div class="box"><b>ยินดีด้วย คุณผ่านหลักสูตร AgroLink NextGen Thailand แล้ว</b>ดาวน์โหลดใบประกาศได้ทันที หากต้องการเป็น CEO จังหวัด กรุณายืนยันพื้นที่และส่งข้อมูลเพื่อให้ส่วนกลางพิจารณา</div><div class="row"><a class="cta" id="apply" href="/nextgen77/apply/">สมัครรับการแต่งตั้ง</a><button class="soft" id="pdf">ดาวน์โหลดใบประกาศ</button><a class="cta soft" href="/nextgen77/apply/">ติดตามสถานะ</a><a class="cta soft" href="/nextgen77/#calculator">คำนวณรายได้</a></div><p id="pdfNote" class="note" role="status"></p><section id="cert"><small>AGROLINK &nbsp; / &nbsp; NEXTGEN THAILAND PARTNER ACADEMY</small><h2>ใบรับรองการผ่านหลักสูตร</h2><p>ขอมอบให้แก่</p><strong>'+esc(s.learner)+'</strong><p>ผ่านการเรียนหลักสูตร CEO จังหวัดครบ 12 บท<br>ผลสอบ '+s.score+' / 12 คะแนน</p><p>ออกเมื่อ '+date(s.issued)+'</p><div class="note">เลขที่ '+esc(s.certificate)+'<br>รับรองผลการเรียนเท่านั้น การแต่งตั้ง CEO จังหวัดต้องผ่านการพิจารณาแยกต่างหาก</div></section><div class="row"><button id="print">พิมพ์ใบรับรอง / บันทึก PDF</button></div>';
 return '<h2>ทดสอบความพร้อมเป็น CEO จังหวัด</h2><p>ข้อสอบ 12 ข้อ ผ่านเมื่อได้อย่างน้อย 80% (10 ข้อ) สอบซ้ำได้หากยังไม่ผ่าน</p>'+(s.attempts?'<div class="box">คะแนนล่าสุด '+s.score+'/12 · ยังไม่ผ่าน ทบทวนเนื้อหาแล้วลองสอบอีกครั้ง</div>':'')+(!member?'<p>เข้าสู่ระบบและผ่านแบบทดสอบท้ายบทครบทั้ง 12 บทก่อนสอบ</p>'+login:!course.exam?'<p>เหลืออีก '+(12-s.done)+' บทก่อนสอบ</p>'+go(s.done):form(course.exam));
}
// ---- ข้อสอบคู่มือ 90 วัน: โจทย์ส่งมาหลังเข้าสู่ระบบ ตรวจที่ backend บอกคะแนนและหัวข้อที่ควรทบทวน
const pbGate='<h2>ข้อสอบคู่มือ 90 วัน</h2><p>สำหรับ CEO จังหวัดและสมาชิกในทีม เข้าสู่ระบบที่พอร์ทัล CEO จังหวัด แล้วเปิดข้อสอบจากเมนู "คู่มือ 90 วัน"</p><a class="cta" href="/agent/">ไปพอร์ทัล CEO จังหวัด</a>';
async function pbCall(answers){
 const res=await fetch(root+'/agent/playbook/exam',{method:answers?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:answers?JSON.stringify({answers}):undefined,cache:'no-store'});
 if([401,403].includes(res.status))throw Error('gate');
 if(!res.ok)throw Error(res.status===409?'ยังเปิดสอบไม่ได้ ทีมงาน AgroLink กำลังเตรียมระบบ':'เชื่อมต่อไม่สำเร็จ กรุณาลองใหม่');
 return res.json();
}
async function playbook(){
 if(!token){$('view').innerHTML=pbGate;return}
 $('view').innerHTML='<h2>ข้อสอบคู่มือ 90 วัน</h2><p>กำลังเปิดข้อสอบ…</p>';
 let d;
 try{d=await pbCall()}catch(err){if(active===PB)$('view').innerHTML=err.message==='gate'?pbGate:'<h2>ข้อสอบคู่มือ 90 วัน</h2><p>'+esc(err.message)+'</p>';return}
 if(active!==PB)return;
 const r=d.result,passed=r&&r.passed_at;
 $('view').innerHTML='<h2>ข้อสอบคู่มือ 90 วัน</h2><p>'+d.total+' ข้อ ผ่านเมื่อตอบถูกอย่างน้อย '+d.need+' ข้อ ('+d.pass_percent+'%) สอบซ้ำได้ ผลสอบชุดนี้แยกจากข้อสอบปลายหลักสูตร 12 ข้อ</p>'+
  (r?'<div class="box"><b>'+(passed?'ผ่านแล้วเมื่อ '+date(r.passed_at):'ยังไม่ผ่าน')+'</b>คะแนนสูงสุด '+r.best_score+' / '+r.total+' · สอบแล้ว '+r.attempts+' ครั้ง</div>':'')+
  (d.ready?'':'<div class="box">ยังเปิดสอบไม่ได้ ทีมงาน AgroLink กำลังเตรียมระบบ</div>')+
  (passed?'<button type="button" class="soft" id="pbAgain">ทำข้อสอบอีกครั้ง</button>':'')+
  '<form id="pbForm"'+(passed||!d.ready?' hidden':'')+'>'+d.questions.map(question).join('')+'<button type="submit">ส่งคำตอบ '+d.total+' ข้อ</button></form><div id="result" aria-live="polite"></div>';
 if($('pbAgain'))$('pbAgain').onclick=()=>{$('pbForm').hidden=false;$('pbAgain').remove()};
 $('pbForm').onsubmit=async e=>{
  e.preventDefault();
  const f=e.currentTarget,b=f.querySelector('button[type=submit]'),v=new FormData(f);b.disabled=true;
  try{
   const g=await pbCall(Object.fromEntries(d.questions.map((x,i)=>[x.id,Number(v.get('q'+i))])));
   if(!f.isConnected)return;
   $('result').innerHTML='<div class="box"><b>'+(g.pass?'ผ่านแล้ว':'ยังไม่ผ่าน')+' ได้ '+g.score+' / '+g.total+' คะแนน</b>'+(g.review.length?'หัวข้อที่ควรทบทวน:<ul>'+g.review.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':'ตอบถูกทุกข้อ')+'<p>'+(g.pass?'กลับไปทำเช็กลิสต์ต่อที่<a href="/agent/dashboard.html">พอร์ทัล CEO จังหวัด</a>':'ทบทวนในคู่มือแล้วแก้คำตอบด้านบน ส่งใหม่ได้ทันที')+'</p></div>';
   $('result').scrollIntoView({block:'nearest'});
  }catch(err){if(f.isConnected){if(err.message==='gate')$('view').innerHTML=pbGate;else $('result').textContent=err.message}}finally{b.disabled=false}
 };
}
function show(i,scroll=true){
 active=i;menu();if(i===PB)playbook();else if(i>=MK){$('view').innerHTML=market(i-MK);$('mkq').onsubmit=e=>{e.preventDefault();const ok=Number(new FormData(e.currentTarget).get('q0'))===MARKET_LESSONS[i-MK].key,next=i-MK+1<MARKET_LESSONS.length;$('result').innerHTML='<div class="box">'+(ok?'ตอบถูกแล้ว '+(next?'<button data-to="'+(i+1)+'">บทถัดไป →</button>':'ครบทุกบทแล้ว'):'ยังไม่ถูก ลองอ่านขั้นตอนด้านบนอีกครั้ง')+'</div>';$('result').scrollIntoView({block:'nearest'})}}else $('view').innerHTML=i===12?exam():lesson(i);
 if($('print'))$('print').onclick=()=>window.print();
 // มีใบสมัครค้างอยู่ = พาไปใบเดิม
 if($('apply'))fetch(root+'/ceo/me',{headers:{Authorization:'Bearer '+token},cache:'no-store'}).then(r=>r.ok?r.json():null).then(m=>{const x=m&&m.applications.find(z=>!['rejected','withdrawn'].includes(z.status)),b=$('apply');if(x&&b){b.href='/nextgen77/apply/?id='+x.id;if(x.status==='draft')b.textContent='กรอกใบสมัครต่อ';else b.style.display='none'}}).catch(()=>{});
 if($('pdf'))$('pdf').onclick=async()=>{const b=$('pdf');b.disabled=true;$('pdfNote').textContent='กำลังสร้างไฟล์…';try{const r=await fetch(api+'/certificate.pdf',{headers:{Authorization:'Bearer '+token},cache:'no-store'});if(!r.ok)throw 0;const u=URL.createObjectURL(await r.blob()),l=document.createElement('a');l.href=u;l.download='AgroLink-NextGen-Certificate.pdf';l.click();setTimeout(()=>URL.revokeObjectURL(u),60000);$('pdfNote').textContent=''}catch{$('pdfNote').textContent='ดาวน์โหลดไม่ได้ ลองใหม่อีกครั้ง'}finally{b.disabled=false}};
 if($('quiz'))$('quiz').onsubmit=submit;
 if(scroll){if(matchMedia('(max-width:820px)').matches)$('syllabus').open=false;$('view').focus();$('view').scrollIntoView()}
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button[data-to]');if(!b)return;
 const i=+b.dataset.to;history.replaceState(null,'','#'+(i>=MK?'market-'+(i-MK+1):i===PB?'playbook':i===12?'exam':i+1));show(i);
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
 const mk=/^market-([1-9])$/.exec(hash);
 show(mk&&MARKET_LESSONS[mk[1]-1]?MK+Number(mk[1])-1:hash==='playbook'?PB:hash==='exam'?12:/^([1-9]|1[0-2])$/.test(hash)?+hash-1:course.state.done,false);
}
start();
