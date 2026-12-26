(() => {
 const api=location.hostname==='localhost'||location.hostname==='127.0.0.1'?'http://localhost:4000':'https://agrolink-backend-vhv6.onrender.com';
 const base=location.hostname.endsWith('.agrolinkthai.com')?'https://www.agrolinkthai.com':'';
 function mount(box){
  if(!box||box.dataset.ready)return;
  box.dataset.ready='true';
  box.style.cssText='margin:22px auto;padding:20px;background:#fff8eb;border:1px solid #eeddbd;border-radius:18px;width:min(100%,1100px);box-sizing:border-box;color:#143e30;text-align:left';
  box.innerHTML=`<div style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap"><strong style="color:#9f381e;font-size:20px">ประกาศขายด่วนทั่วไทย</strong><a style="color:#126342;font-weight:700" href="${base}/urgent-sale.html">ดูตลาดทั้งหมด →</a></div><div data-rows style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:12px"></div><a href="${base}/urgent-sale.html#post" style="color:#10573c;display:inline-block;margin-top:10px">ลงประกาศ 100 บาท / 7 วัน · เผยแพร่ครบ 77 จังหวัด</a>`;
  const rows=box.querySelector('[data-rows]');
  async function refresh(){
   if(!box.isConnected)return;
   try{
    const r=await fetch(api+'/urgent-sales',{cache:'no-store'});if(!r.ok)throw Error();
    const ads=(await r.json()).items.filter(a=>Date.parse(a.expires_at)>Date.now());
    rows.replaceChildren();
    for(const a of ads.slice(0,3)){
     const link=document.createElement('a');link.style.cssText='margin-top:12px;display:flex;align-items:center;gap:12px;color:#173c30;overflow-wrap:anywhere';
     link.href=base+'/urgent-sale.html?id='+encodeURIComponent(a.id);
     const img=new Image();img.src=api+'/urgent-sales/'+encodeURIComponent(a.id)+'/photo';img.loading='lazy';img.alt='';img.style.cssText='height:75px;width:78px;border-radius:10px;object-fit:cover';
     const text=document.createElement('span');text.textContent=a.title;
     const price=document.createElement('small');price.textContent=Number(a.price).toLocaleString('th-TH')+' บาท/'+a.unit+' · '+a.province_name_th;
     price.style.display='block';text.append(price);link.append(img,text);rows.append(link);
    }
   }catch{rows.replaceChildren()}
   setTimeout(refresh,60000);
  }
  refresh();
 }
 window.UrgentFeed=mount;
 const box=document.querySelector('[data-urgent-feed]');if(box)mount(box);
})();