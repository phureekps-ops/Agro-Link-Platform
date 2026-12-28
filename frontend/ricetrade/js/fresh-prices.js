window.FreshPrices=(()=>{
  const $=id=>document.getElementById(id);
  const api=AgroLinkRiceAPI, path='/ricetrade/cassava-prices';
  const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el};
  const day=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const dateLabel=d=>new Date(d+'T00:00:00+07:00').toLocaleDateString('th-TH',{dateStyle:'long',timeZone:'Asia/Bangkok'});
  let points=[],date='',current=()=>false,gen=0,boardRequest=0,shownDay='',busy=false;
  const msg=text=>{$('quoteMessage').textContent=text};
  async function refresh(){
    const seq=++boardRequest,box=$('priceBoard');
    try{
      const res=await fetch(API_BASE+'/public/cassava-prices',{cache:'no-store'});
      if(!res.ok) throw Error();
      const data=await res.json();
      if(seq!==boardRequest)return;
      shownDay=data.date;
      $('dayLabel').textContent=dateLabel(shownDay)+' · ราคา ณ จุดรับซื้อ (บาท/กก.)';
      box.replaceChildren();
      if(!data.quotes.length)box.textContent='วันนี้ยังไม่มีโรงงานประกาศราคารับซื้อ';
      for(const q of data.quotes){
        const item=node('article',''),prices=node('div','');
        prices.className='stats';
        for(const n of [25,30]){
          const v=q['price'+n];
          if(v!=null)prices.append(node('b','แป้ง '+n+'% · '+Number(v).toFixed(2)+' บาท/กก.'));
        }
        item.append(node('strong',q.org_name),node('div',[q.name,q.province].filter(Boolean).join(' · ')),prices);
        if(q.terms)item.append(node('p',q.terms));
        item.append(node('small','อัปเดต '+new Date(q.updated_at).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'})+' น.'));
        box.append(item);
      }
    }catch{
      if(seq===boardRequest){box.textContent='โหลดราคาไม่ได้ กรุณากดอัปเดตราคาอีกครั้ง';shownDay='';}
    }
  }
  const selected=()=>points.find(p=>p.point_id===$('quotePoint').value);
  function fill(){
    const point=selected();
    if(!point)return;
    for(const n of [25,30])$('price'+n).value=point['price'+n]??'';
    $('quoteTerms').value=point.terms||'';
    $('withdrawQuote').hidden=!point.active;
    $('publishQuote').textContent=point.active?'บันทึกราคาใหม่':'เผยแพร่ราคา';
    $('quoteState').textContent=dateLabel(date)+' · '+(point.active?'กำลังเผยแพร่':point.revision?'ถอนประกาศแล้ว':'ยังไม่ได้ประกาศ');
  }
  function display(open){
    $('quoteEditor').hidden=!open;
    $('openQuotes').setAttribute('aria-expanded',String(open));
    $('openQuotes').textContent=open?'ปิดแบบฟอร์ม':'ประกาศราคารับซื้อวันนี้';
  }
  async function editor(pointId){
    const id=++gen;
    try{
      const data=await api.get(path);
      if(gen!==id||!current())return;
      date=data.date;points=data.points;
      const sel=$('quotePoint');
      sel.replaceChildren();
      if(!points.length){
        display(false);
        msg('กรุณาเพิ่มจุดรับสินค้าที่เปิดใช้งานและเลือกประเภทโรงงานแปรรูปก่อน ');
        const a=node('a','จัดการจุดรับซื้อ →');a.href='dashboard.html?factory=starch&feedPage=points';
        $('quoteMessage').append(a);return;
      }
      for(const p of points)sel.add(new Option([p.name,p.province].filter(Boolean).join(' · '),p.point_id));
      if(points.some(p=>p.point_id===pointId))sel.value=pointId;
      fill();display(true);
    }catch{if(id===gen){display(false);msg('โหลดจุดรับซื้อไม่ได้ กรุณาลองอีกครั้ง')}}
  }
  async function save(action){
    const p=selected();
    if(!p||busy||!current())return;
    if(date!==day()){display(false);msg('เปลี่ยนวันแล้ว กรุณาเปิดแบบฟอร์มใหม่');return}
    const body={action,date,point_id:p.point_id,revision:p.revision||0};
    if(action==='publish'){
      for(const n of [25,30])body['price'+n]=$('price'+n).value===''?null:Number($('price'+n).value);
      if(!body.price25&&!body.price30){msg('กรุณากรอกอย่างน้อยหนึ่งราคา');return}
      body.terms=$('quoteTerms').value.trim();
    }
    if(!confirm((action==='publish'?'เผยแพร่ราคาต่อสาธารณะ':'ถอนประกาศ')+' ที่ '+p.name+' วันที่ '+dateLabel(date)+' หรือไม่'))return;
    const id=gen;
    busy=true;
    const controls=[$('openQuotes'),...$('quoteEditor').elements];
    controls.forEach(x=>x.disabled=true);
    try{
      await api.put(path,body);
      if(id!==gen||!current())return;
      msg(action==='publish'?'เผยแพร่ราคาแล้ว':'ถอนประกาศแล้ว');
      await Promise.all([refresh(),editor(p.point_id)]);
    }catch(err){
      if(id!==gen)return;
      if(err.status===409){display(false);msg('ข้อมูลเปลี่ยนไป กรุณาเปิดแบบฟอร์มใหม่');refresh()}
      else msg('บันทึกไม่ได้ กรุณาตรวจสอบสิทธิ์และราคาอีกครั้ง');
    }finally{controls.forEach(x=>x.disabled=false);busy=false}
  }
  $('refreshBoard').onclick=refresh;
  $('openQuotes').onclick=()=>{msg('');if(!$('quoteEditor').hidden)display(false);else if(current())editor()};
  $('quotePoint').onchange=()=>{msg('');fill()};
  $('quoteEditor').onsubmit=e=>{e.preventDefault();save('publish')};
  $('withdrawQuote').onclick=()=>save('withdraw');
  refresh();
  setInterval(refresh,60000);
  function rollover(){
    if(shownDay&&shownDay!==day()){$('priceBoard').replaceChildren();shownDay='';refresh()}
    if(date&&date!==day()){date='';display(false);msg('เปลี่ยนวันแล้ว กรุณาเปิดแบบฟอร์มใหม่')}
  }
  setInterval(rollover,1000);
  window.addEventListener('focus',rollover);
  return {
    enable(check){current=check;$('priceLogin').hidden=true;$('openQuotes').hidden=false},
    reset(){gen++;current=()=>false;points=[];date='';msg('');display(false);$('priceLogin').hidden=false;$('openQuotes').hidden=true}
  };
})();