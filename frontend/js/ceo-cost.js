'use strict';
window.AgroCost=async function(root,hq,api){
 const names={admin:'บริหารระบบ',ai:'AI / API',image:'ภาพดาวเทียม',analysis:'วิเคราะห์ดาวเทียม',cloud:'Cloud เฉพาะโครงการ',sms:'SMS / OTP',maps:'GPS และแผนที่',storage:'พื้นที่จัดเก็บ',staff:'ทีมส่วนกลาง',marketing:'การตลาด',local:'สำนักงานและพนักงานจังหวัด'};
 const stages={draft:'กำลังจัดสรร',published:'รอ CEO ตรวจสอบ',closed:'ปิดงวดจำลอง'};
 const errors={duplicate_scene:"ภาพและสิทธิ์เดียวกันมีค่าภาพแล้ว ตรวจการใช้ซ้ำก่อน",forbidden:'บัญชีนี้ไม่มีสิทธิ์',stale_cost:'ข้อมูลเปลี่ยนแล้ว กดโหลดใหม่ก่อนทำรายการ',duplicate_cost:'เลขบิลและบรรทัดนี้เคยใช้แล้ว กรุณาตรวจสอบงวดเดิม',cost_state:'ตรวจสถานะรายการ งบคงเหลือ และสิทธิ์ผู้อนุมัติที่ต้องเป็นคนละคนกับผู้จัดทำ',review_source:'ตรวจเลขสัญญาและส่วนแบ่งที่พักไว้ก่อน',no_weight:'ระบุน้ำหนักเฉพาะผู้ใช้จริงอย่างน้อยหนึ่งราย',invalid_total:'ภาษีซื้อและส่วนลดเกินยอดบิล',invalid_owner:'ตรวจรหัสสัญญาและน้ำหนัก',invalid_ref:'ใช้เลขอ้างอิงที่ไม่เว้นวรรค เช่น SAT-009/1',invalid_cost:'ตรวจข้อมูล จำนวนเงิน และช่องบังคับ',free_image:'ภาพฟรีต้องมีค่าภาพเป็นศูนย์',no_rights:'ตรวจสอบสิทธิ์ใช้ภาพก่อน'};
 const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
 const money=n=>n==null?'รอตรวจ':(n/100).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
 const text=(name,title,v='',attrs='required maxlength="100"')=>'<label>'+title+'<input name="'+name+'" value="'+esc(v)+'" '+attrs+'></label>';
 const amt=(k,t,v=0)=>text(k,t,v/100,'type="number" step="0.01" min="0" required');
 const btn=(label,action='',id='',ref='')=>'<button type="'+(action?'button':'submit')+'" data-op="'+action+'" data-id="'+esc(id)+'" data-ref="'+esc(ref)+'">'+label+'</button>';
 const grid=x=>'<div class="grid">'+x+'</div>';
 const stats=pairs=>grid(pairs.map(([a,b])=>'<div class="stat">'+a+'<strong>'+money(b)+'</strong></div>').join(''));
 const table=(cols,rows)=>'<div class="scroll"><table><thead><tr>'+cols.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
 const label=o=>esc([o.province,o.code,o.name,o.contract_no].filter(Boolean).join(' · '));
 const details=(title,body)=>'<details><summary>'+title+'</summary>'+body+'</details>';
 const box=x=>'<article>'+x+'</article>';
 const url=(hq?'/workos':'/agent')+'/cost/';
 let period=new Date(Date.now()+25200000).toISOString().slice(0,7),data,busy=false,filter='';
 root.className='acost';
 root.innerHTML='<div class="notice" role="status"></div><div class="content">กำลังโหลด…</div>';
 const notice=root.firstChild,content=root.lastChild;
 function error(e){notice.textContent=errors[e.message]||'ดำเนินการไม่ได้ โปรดตรวจสิทธิ์และการเชื่อมต่อ แล้วโหลดข้อมูลอีกครั้ง';}
 const eligible=Object.keys(names).filter(k=>!['admin','local','staff','marketing'].includes(k));
 function profile(id){
  const a=data.available.find(x=>x.id===id);
  if(!a)return 'ยังไม่มีเขตสัญญาในเดือนนี้';
  const o=data.owners.find(x=>x.id===id)||a;
  const tax=(k,t)=>'<h3>'+t+'</h3>'+grid(amt(k+'v','VAT (%)',o[k]?.vat)+amt(k+'w','หัก ณ ที่จ่าย (%)',o[k]?.wht)+text(k+'e','อ้างอิงกฎภาษี (เว้นว่างเพื่อพักยอด)',o[k]?.evidence,'maxlength="180"'));
  return '<p>'+esc(a.statement_no||'ยังไม่มีใบส่วนแบ่งที่อนุมัติ ใช้ฐาน 0 บาท')+' · ฐาน '+money(a.income)+' บาท · เริ่ม '+esc(a.start)+'</p>'+
   (a.issues.length||!a.contract_no?'<p class="warn">พักรอตรวจสัญญาหรือบรรทัดคืนเงิน '+esc(a.issues.join(', '))+'</p>':
   amt('budget','งบดาวเทียมก่อนเครดิต (บาท)',o.budget)+'<h3>เครดิตตามบริการ (บาท)</h3>'+grid(eligible.map(k=>amt(k,names[k],o.credits?.[k])).join(''))+
   '<p>ใช้เฉพาะกรณีราคาก่อน VAT และกฎเดียวต่อทิศทาง หากมีหลายฐานหรือเอกสารต่างประเทศให้เว้นอ้างอิงและพักยอด</p>'+
   tax('inTax','ส่วนกลางจ่าย CEO')+tax('outTax','CEO จ่ายส่วนกลาง')+btn('บันทึกสัญญาในงวดจำลอง'));
 }
 function forms(){
  const opts=data.available.map(a=>'<option value="'+a.id+'">'+label(a)+'</option>').join('');
  const profiles=details('1  เลือกสัญญาและกำหนดงบ • เครดิต • ภาษี','<form data-kind="profile"><label>CEO จังหวัด<select name="owner">'+opts+'</select></label><div data-config>'+profile(data.available[0]?.id)+'</div></form>');
  const weights=data.owners.map(o=>text(o.id,label(o),'','type="number" min="0" step="1" placeholder="น้ำหนักสุทธิ เช่น 600 ไร่"')).join('');
  const bills=details('2  เพิ่มต้นทุนหรือประมาณการดาวเทียม','<form data-kind="bill">'+grid('<label>หมวด<select name="service">'+Object.entries(names).slice(1).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+'</select></label>'+text('ref','ผู้ขาย-เลขบิล/บรรทัด')+text('detail','หลักฐาน / โครงการ (สำหรับส่วนกลาง)')+text('unit','หน่วยของน้ำหนัก','หน่วย')+amt('gross','ยอดรวม VAT (บาท)')+amt('vat','ภาษีซื้อที่ใช้สิทธิ์ได้ (บาท)')+amt('discount','ส่วนลด / เงินสนับสนุน (บาท)'))+
   '<div data-sat hidden>'+grid(text('scene','รหัสภาพและรอบถ่าย','','maxlength="100"')+text('scope','อ้างอิงขอบเขตและการตัดพื้นที่ซ้ำ','','maxlength="200"')+text('license','สิทธิ์ที่ใช้ร่วมกันได้','','maxlength="150"')+text('criteria','เกณฑ์ตรวจรับและเมฆ','','maxlength="150"'))+
   '<label><input type="checkbox" name="rights"> ตรวจสิทธิ์ใช้ภาพและน้ำหนักพื้นที่สุทธิแล้ว</label><label><input type="checkbox" name="free"> ภาพเปิดใช้ฟรี</label></div>'+
   '<label><input type="checkbox" name="central"> ส่วนกลางรับเองทั้งหมด (ใช้กับทีมส่วนกลางและการตลาดเสมอ)</label>'+
   '<p>ระบุน้ำหนักเต็มหน่วยหลังตัดพื้นที่ซ้ำ เว้นว่างถ้าไม่ร่วมบิล เช่น ใช้หน่วยตารางเมตรสำหรับพื้นที่เศษไร่ ค่าใช้จ่ายสำนักงานเลือกเพียงรายเดียว</p>'+grid(weights)+btn('เพิ่มรายการจำลอง')+'</form>');
  return profiles+bills+details('นำเข้าบิลเป็นชุด','<form data-kind="batch"><p>ไฟล์ JSON สูงสุด 250 บรรทัด ใช้เงินหน่วยสตางค์ ใช้เลขอ้างอิงผู้ขาย-บิล/บรรทัดซึ่งไม่เคยนำเข้ามาก่อน</p>'+btn('โหลดตัวอย่าง JSON','sample')+'<input required type="file" accept=".json" name="batch">'+btn('นำเข้า')+'</form>');
 }
 function report(o){
  const c=o.calc,draft=data.state==='draft',open=data.state==='published';
  const budget='<p class="'+(c.warning?'warn':'muted')+'">ดาวเทียม · งบ '+money(o.budget)+' ใช้ '+money(c.used)+' จอง '+money(c.reserved)+' เหลือ '+money(o.budget-c.used-c.reserved)+' บาท '+(c.warning?' • ใช้งบตั้งแต่ 80%':'')+'</p>';
  if(!c.lines)return box('<h2>'+label(o)+'</h2>'+budget+'รอส่วนกลางส่งใบจำลอง');
  const lines=c.lines.map(l=>[esc(l.ref),names[l.service],l.weight?l.weight+' '+esc(l.unit):c.bps/100+'%',money(l.amount),money(l.credit),money(l.net),o.holds[l.ref]?esc(o.holds[l.ref]):(!hq&&open&&!o.confirmed&&l.net?btn('โต้แย้ง','dispute',o.id,l.ref):'')]);
  const taxes=[['ส่วนกลางจ่าย CEO',c.incoming],['CEO จ่ายส่วนกลาง',c.outgoing]].map(([k,v])=>[k,...['base','vat','wht','net'].map(x=>money(v?.[x]))]);
  return box('<h2>'+label(o)+'</h2>'+(hq&&draft?btn('นำสัญญาที่ไม่มีบิลออกจากร่าง','remove',o.id):'')+'<p>เดือนสัญญาที่ '+c.age+' · '+esc(o.statement_no||'ไม่มีใบส่วนแบ่ง')+' · '+(o.confirmed?'ยืนยันแล้ว':draft?'ร่าง':'รอตรวจ')+'</p>'+budget+
   stats([['ส่วนแบ่งที่ยืนยัน',c.base],['ค่าบริการหลังเครดิต',c.total],['คงเหลือก่อนภาษี',c.before],['ยอดโอนจำลอง',c.transfer]])+
   table(['อ้างอิง','บริการ','น้ำหนัก / อัตรา','ก่อนเครดิต','เครดิต','สุทธิ','ข้อโต้แย้ง'],lines)+
   '<p>สำนักงานจ่ายเอง '+money(c.local)+' บาท · ผลดำเนินงานก่อนภาษี '+money(c.operating)+' บาท</p>'+
   table(['ทิศทางจำลอง','ฐาน','VAT','หัก ณ ที่จ่าย','สุทธิ'],taxes)+
   '<p>ยอดค้างจำลอง '+money(c.due)+' บาท · พักข้อพิพาท '+money(c.held)+' บาท</p>'+
   (c.held?'<p>ประมาณการเฉพาะส่วนไม่พิพาท '+money(c.previewTransfer)+' บาท</p>':'')+
   (c.transfer===null?'<p class="warn">พักยอดโอนจนกว่าจะตรวจภาษีและข้อโต้แย้งครบ</p>':'')+
   details('โควตาคงเหลือ',table(['บริการ','เครดิตต้นงวด','คงเหลือ'],eligible.map(k=>[names[k],money(o.credits[k]||0),money(c.remaining[k]||0)])))+
   (o.decision?'<p>เหตุผลแก้ไขงวด '+esc(o.decision)+'</p>':'')+
   (hq?details('บรรทัดส่วนแบ่งต้นทาง',table(['รหัส','บริการ','อ้างอิง','ส่วนแบ่ง'],o.lines.map(l=>[esc(l.id),esc(l.service),esc(l.source),money(l.amount)]))):'')+
   (!hq&&open&&!o.confirmed&&!Object.keys(o.holds).length?btn('ยืนยันใบจำลอง','confirm',o.id):''));
 }
 function billCard(b){
  const info=b.shares.map(s=>{
   const o=data.owners.find(x=>x.id===s.id);
   const ok=b.approvals.includes(s.id);
   return '<div>'+label(o)+' · '+s.weight+' '+esc(b.unit)+' · '+money(s.amount)+' บาท '+(b.satellite?(ok?'✓ ยืนยันแล้ว':hq?'รอยืนยัน':btn('ยืนยันวงเงินจำลอง','consent',s.id,b.ref)):'')+'</div>';
  }).join('');
  return '<article><b>'+esc(b.ref)+' · '+names[b.service]+' '+(hq?money(b.total)+' บาท':'')+'</b>'+
    (hq?'<p>'+esc(b.detail)+(b.satellite?' · '+esc(b.scope)+' · '+esc(b.proof):'')+' · บิล '+money(b.gross)+' หัก VAT ซื้อ '+money(b.vat)+' ส่วนลด '+money(b.discount)+(b.central?' · ส่วนกลางรับเอง':'')+'</p>':'')+
    (b.satellite?'<p>ภาพ '+esc(b.scene)+' · '+esc(b.license)+' · '+esc(b.criteria)+' · '+(b.accepted?'ตรวจรับแล้ว':'รอตรวจรับ')+'</p>':'')+info+
    (hq&&data.state==='draft'?(b.satellite&&!b.accepted&&b.shares.every(x=>b.approvals.includes(x.id))&&b.creator!==data.actor?btn('บันทึกตรวจรับจำลอง','accept','',b.ref):'')+btn('ยกเลิกบรรทัด','void','',b.ref):'')+'</article>';
 }
 function render(){
  const d=data,owners=d.owners.filter(o=>!filter||o.id===filter);
  const total=fn=>owners.reduce((a,o)=>a+fn(o.calc),0);
  let html='<div class="hero"><h1>ต้นทุนจังหวัดและยอดรับสุทธิ</h1>โหมดจำลองเท่านั้น • ไม่มีการหักเงิน ซื้อภาพ หรือออกเอกสารภาษีจริง<div class="row"><label>รอบเดือน<input type="month" value="'+period+'" id="costPeriod"></label>'+btn('โหลดใหม่','reload')+btn('พิมพ์ / PDF','print')+btn('ส่งออก CSV','csv')+'</div>'+stages[d.state]+' · รุ่น '+d.revision+'</div>';
  if(hq){
   html+='<label>กรองใบแจ้งยอดตามจังหวัดและสัญญา<select id="costOwner"><option value="">ทุกสัญญา</option>'+d.owners.map(o=>'<option value="'+o.id+'" '+(o.id===filter?'selected':'')+'>'+label(o)+'</option>').join('')+'</select></label>';
   html+=stats([['รายได้ CEO',total(c=>c.base)],['ค่าบริหาร',total(c=>c.admin)],['บริการหลังเครดิต',total(c=>c.total-c.admin)],['วงเงินดาวเทียมที่จอง',total(c=>c.reserved)]]);
   if(!filter)html+='<p>ต้นทุนส่วนกลางและเครดิตที่รับเอง '+money(d.bills.filter(x=>x.central&&!x.void&&x.accepted).reduce((a,x)=>a+x.total,0)+total(c=>c.lines.reduce((a,x)=>a+x.credit,0)))+' บาท</p>';
   if(d.example)html+=details('ตัวอย่างคำนวณตาม SDS • ข้อมูลสมมติ ไม่บันทึกเข้าบัญชี',
    '<p>รายได้ 500,000 บาท • ค่าบริหาร 5% • เครดิตภาพ 1,000 บาท • สมมติ VAT 7% และหัก ณ ที่จ่าย 3% ทั้งสองฝั่ง</p>'+
    '<p>พื้นที่ A และ B ทับกัน 100 ไร่ เมื่อแบ่งพื้นที่ซ้อนเท่ากัน พื้นที่สุทธิ A / B / C เท่ากับ 600 / 300 / 300 ไร่ ต้นทุนภาพและวิเคราะห์ 15,000 บาท</p>'+
    stats([['ส่วนแบ่งหลังค่าบริการ',d.example.before],['หลังค่าใช้จ่ายสำนักงาน',d.example.operating],['ยอดโอนสมมติ',d.example.transfer]])+
    table(['บริการ A','ต้นทุน','เครดิต','สุทธิ'],d.example.lines.map(l=>[names[l.service],money(l.amount),money(l.credit),money(l.net)])));
   if(d.state==='draft')html+=forms();
   if(d.state==='draft'&&d.owners.length)html+=box('<b>ขั้นตอนก่อนส่งใบจำลอง</b><p>ให้เจ้าของสัญญาทุกรายยืนยันวงเงินภาพในพอร์ทัล CEO แล้วให้ผู้ตรวจคนอื่นบันทึกผลตรวจรับและอนุมัติใบจำลอง</p>');
   if(d.bills.some(b=>b.void))html+=details('บิลยกเลิก',table(['เลขอ้างอิง','ยอด','เหตุผล'],d.bills.filter(b=>b.void).map(b=>[esc(b.ref),money(b.total),esc(b.reason)])));
  }
  html+='<h2>ใบแจ้งยอดจำลอง • บาท</h2>'+(owners.map(report).join('')||box('ยังไม่มีใบแจ้งยอดในเดือนนี้'))+
   '<h2>'+(hq?'บิลและคำขอ':'คำขอดาวเทียม')+'</h2>'+d.bills.filter(b=>!b.void&&(!filter||b.shares.some(x=>x.id===filter))).map(billCard).join('');
  if(hq){
   if(d.state==='draft'&&owners.length)html+=d.canReview?btn('ตรวจและเผยแพร่ใบจำลองให้ CEO','publish'):'<p>รอผู้ตรวจ WorkOS คนอื่นอนุมัติ</p>';
   if(d.state==='published')html+=btn('คืนแก้และขอยืนยันใหม่','reopen')+(d.canReview?btn('ปิดงวดจำลอง','close'):'');
   html+=details('ประวัติ 100 รายการล่าสุด',table(['รุ่น','รายการ','ผู้ดำเนินการ','เวลา'],d.audit.map(x=>[x.revision,esc(x.action),esc(x.actor),esc(x.created_at)])));
  }
  content.innerHTML=html;
 }
 function download(name,s){
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([s],{type:'application/octet-stream'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);
 }
 function csv(){
  const rows=[['จำลอง','CEO','สัญญา','บริการ','บรรทัด','บาท','เครดิต','สุทธิ']];
  for(const o of data.owners)if(!filter||filter===o.id)for(const l of o.calc.lines||[])rows.push([period,o.name,o.contract_no,names[l.service],l.ref,l.amount/100,l.credit/100,l.net/100]);
  for(const o of data.owners)if((!filter||filter===o.id)&&o.calc.lines){
   const c=o.calc;
   for(const [k,t] of [['ส่วนกลางจ่าย CEO',c.incoming],['CEO จ่ายส่วนกลาง',c.outgoing]])if(t){
    for(const [key,title] of [['base','ฐาน'],['vat','VAT'],['wht','หัก ณ ที่จ่าย'],['net','สุทธิ']])rows.push([period,o.name,o.contract_no,k,title,'','',t[key]/100]);
   }
   rows.push([period,o.name,o.contract_no,'ยอดโอนจำลอง','','','',c.transfer===null?'รอตรวจ':c.transfer/100]);
  }
  download('cost-simulation-'+period+'.csv','\ufeff'+rows.map(r=>r.map(v=>'"'+String(v).replace(/^[\s=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n'));
 }
 async function load(){
  const month=period;
  try{const d=await api.get(url+month);if(period===month){data=d;render();}}catch(e){content.innerHTML=btn('ลองใหม่','reload');error(e);}
 }
 async function send(b){
  if(busy)return;
  busy=true;notice.textContent='กำลังบันทึก…';
  try{await api.post(url+period,{...b,key:crypto.randomUUID(),revision:data.revision});notice.textContent='บันทึกในโหมดจำลองแล้ว';await load();}
  catch(e){error(e);}finally{busy=false;}
 }
 root.onchange=e=>{
  const t=e.target;
  if(t.id==='costPeriod'&&(busy||!t.value)){t.value=period;return;}
  if(t.id==='costPeriod'&&t.value&&!busy){period=t.value;filter='';content.textContent='กำลังโหลด…';load();}
  if(t.id==='costOwner'){filter=t.value;render();}
  if(t.name==='owner')root.querySelector('[data-config]').innerHTML=profile(t.value);
  if(t.name==='service')root.querySelector('[data-sat]').hidden=!['image','analysis'].includes(t.value);
 };
 root.onclick=e=>{
  const a=e.target.closest('button');if(!a||busy)return;
  const {op,id,ref}=a.dataset;if(!op)return;if(op==='remove')filter='';
  if(op==='reload')return load();
  if(op==='print')return window.print();
  if(op==='csv')return csv();
  if(op==='sample')return download('cost-sample.json',JSON.stringify([{service:'ai',ref:'AI-001/1',detail:'ตัวอย่าง',gross:10000,discount:0,vat:0,unit:'คำขอ',items:data.owners.map(o=>({id:o.id,weight:1}))}],null,2));
  const b={op,id,ref};
  if(['void','reopen','dispute','accept'].includes(op)){
   const reason=prompt(op==='accept'?'ระบุเลขหลักฐานตรวจรับและผลตรวจ':'ระบุเหตุผล / รหัสหลักฐาน');if(!reason)return;
   b[op==='accept'?'proof':'reason']=reason;
  }else if(!confirm(a.textContent+' สำหรับงวด '+period+' ใช่หรือไม่'))return;
  send(b);
 };
 root.onsubmit=async e=>{
  e.preventDefault();const f=e.target,x=Object.fromEntries(new FormData(f)),c=k=>Math.round(Number(x[k])*100);
  if(f.dataset.kind==='batch'){
   try{if(x.batch.size>500000)throw Error();const rows=JSON.parse(await x.batch.text());if(!f.isConnected)return;await send({op:'import',rows});}catch{notice.textContent='ไฟล์ JSON ไม่ถูกต้องหรือเกิน 500 KB';}return;
  }
  if(f.dataset.kind==='profile'){
   const rule=k=>x[k+'e'].trim()?{period,vat:c(k+'v'),wht:c(k+'w'),evidence:x[k+'e']}:null;
   return send({op:'profile',id:x.owner,budget:c('budget'),inTax:rule('inTax'),outTax:rule('outTax'),credits:Object.fromEntries(eligible.map(k=>[k,c(k)]))});
  }
  const central=!!x.central||['staff','marketing'].includes(x.service);
  const items=central?[]:data.owners.filter(o=>+x[o.id]>0).map(o=>({id:o.id,weight:+x[o.id]}));
  send({op:'import',rows:[{service:x.service,ref:x.ref,detail:x.detail,unit:x.unit,gross:c('gross'),vat:c('vat'),discount:c('discount'),central,items,
    scene:x.scene,criteria:x.criteria,license:x.license,scope:x.scope,free:!!x.free,rights:!!x.rights}]});
 };
 await load();
};
if(document.getElementById('cost')&&typeof AgroLinkAgentAPI!=='undefined'&&AgroLinkAgentAPI.requireSessionOrRedirect())window.AgroCost(document.getElementById('cost'),false,AgroLinkAgentAPI);
