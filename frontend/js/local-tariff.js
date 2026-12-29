(()=>{
const el=id=>document.getElementById(id), val=id=>el(id).value, put=(id,s)=>{el(id).textContent=s};
const admin=new URLSearchParams(location.search).get('role')==='admin', role=admin?'admin':'agent';
const cars={motorcycle:'มอเตอร์ไซค์',car:'รถเก๋ง',suv:'SUV / MPV',pickup:'ปิกอัพ'};
const labels={base:'3 กม. แรก (บาท)',km:'บาทต่อ กม. ถัดไป',wait:'รอต่อ 15 นาที (บาท)',stop:'จุดส่งเพิ่ม (บาท)',help:'ช่วยยก (บาท)'};
const limits={minBase:'เริ่มต้นขั้นต่ำ',maxBase:'เริ่มต้นสูงสุด',minKm:'ต่อ กม. ขั้นต่ำ',maxKm:'ต่อ กม. สูงสุด'};
const session=()=>JSON.parse(localStorage.getItem('agrolink_'+role+'_session')||'{}').access_token;
const token=session();
el('back').href=role+'/dashboard.html';
let data,seq=0;
function fields(id,map){
 for(const [key,label] of Object.entries(map)){
  const l=document.createElement('label'),i=document.createElement('input');
  i.type='number';i.id=key;i.required=true;i.min=0;l.append(label,i);el(id).append(l);
 }
}
fields('numbers',labels);fields('ranges',limits);
for(const [k,n] of Object.entries(cars))el('vehicle').add(new Option(n,k));
async function api(path,body){
 if(!token||session()!==token)throw Error('โปรดเข้าสู่ระบบอีกครั้ง');
 const r=await fetch(API_BASE+'/local-tariff/'+role+path,{method:body?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 if(!r.ok)throw Error(r.status===400?'ตรวจสอบช่วงราคาและข้อมูลอีกครั้ง':r.status===409?'สถานะเปลี่ยนแล้ว กรุณาโหลดใหม่':'ไม่สามารถดำเนินการได้ โปรดตรวจสอบสิทธิ์บัญชี');
 return r.json();
}
const values=map=>Object.fromEntries(Object.keys(map).map(k=>[k,Number(val(k))]));
function show(){
 if(!data)return;
 const v=val('vehicle'),d=val('district'),[base,km,kg,wait,stop,help]=data.defaults[v];
 put('baseInfo',`อัตรากลาง 3 กม. แรก ${base} บาท ต่อไป ${km} บาท/กม. · ไม่เกิน ${kg} กก. · รอฟรี 15 นาที จากนั้น ${wait} บาท/15 นาที · จุดเพิ่ม ${stop} บาท · ช่วยยก ${help} บาท`);
 const f=data.service_fees;if(f)put('feeRate',` ${f[v]}%${v==='pickup'&&f.farm_cage!==f.pickup?` (รถคอกขนสินค้าเกษตร ${f.farm_cage}%)`:''}`);
 const b=data.bounds[v]||data.limits;
 for(const k in limits)el(k).value=b[k];
 put('bounds',`เริ่มต้น ${b.minBase}–${b.maxBase} บาท · ต่อ กม. ${b.minKm}–${b.maxKm} บาท`);
 const active=code=>data.requests.find(x=>x.vehicle===v&&x.district===code&&x.state==='approved');
 const cfg=(active(d)||active(''))?.config||{base,km,wait,stop,help,start:'00:00',end:'00:00',enabled:true};
 for(const k of [...Object.keys(labels),'start','end'])el(k).value=cfg[k];
 el('enabled').value=cfg.enabled?'yes':'no';
 el('list').replaceChildren();
 for(const r of data.requests){
  const a=document.createElement('article'),c=r.config;
  const title=document.createElement('strong');
  title.textContent=(r.state==='pending'?'รออนุมัติ':'อนุมัติแล้ว')+' · '+cars[r.vehicle]+' · '+(TH_DISTRICTS.find(z=>z[0]===r.district)?.[1]||'ทั้งจังหวัด');
  a.append(title,document.createElement('br'),(c.enabled?(c.start===c.end?'ทั้งวัน':c.start+' – '+c.end):'ปิดรับงาน')+` · 3 กม. แรก ${c.base} บาท · ต่อ กม. ${c.km} · รอ ${c.wait} · จุดเพิ่ม ${c.stop} · ช่วยยก ${c.help}`);
  if(admin&&r.state==='pending'){
   a.append(document.createElement('br'));
   for(const approve of [true,false]){
    const btn=document.createElement('button');btn.textContent=approve?'อนุมัติ':'ปฏิเสธ';
    btn.onclick=()=>submit('/review',{id:r.id,approve});a.append(btn);
   }
  }
  el('list').append(a);
 }
 if(!data.requests.length)put('list','ยังไม่มีคำขอ');
}
async function load(){
 const p=val('province'),id=++seq;
 data=null;el('edit').hidden=el('manage').hidden=el('list').hidden=true;
 put('stats','กำลังโหลด…');
 const res=await api('?province='+p);
 if(id!==seq)return;
 data=res;
 el('district').replaceChildren(new Option('ทั้งจังหวัด',''));
 for(const [k,n,c] of TH_DISTRICTS)if(c===p)el('district').add(new Option(n,k));
 const s=data.stats;
 put('stats',`${data.enabled?'เปิดรับงานในจังหวัด':'ยังไม่เปิดรับงาน'} · รถออนไลน์ ${data.vehicles} คัน · วันนี้เสร็จ ${s.jobs} งาน · ค่าขนส่ง ${s.gross} บาท · ค่าธรรมเนียม ${s.fees} บาท`);
 el('list').hidden=false;el(admin?'manage':'edit').hidden=false;show();
}
async function submit(path,b){
 if(!data)return;
 const nodes=document.querySelectorAll('button,select,input');
 nodes.forEach(n=>n.disabled=true);
 try{await api(path+'?province='+val('province'),b);await load();put('msg',admin?'บันทึกแล้ว':'ส่งคำขอแล้ว รอส่วนกลางอนุมัติ')}
 catch(e){put('msg',e.message)}finally{nodes.forEach(n=>n.disabled=false)}
}
el('proposal').onsubmit=e=>{e.preventDefault();submit('',{vehicle:val('vehicle'),district:val('district'),config:{...values(labels),start:val('start'),end:val('end'),enabled:val('enabled')==='yes'}})};
el('limits').onsubmit=e=>{e.preventDefault();submit('/limits',{vehicle:val('vehicle'),...values(limits)})};
el('province').onchange=()=>{put('msg','');load().catch(e=>put('msg',e.message))};
el('vehicle').onchange=el('district').onchange=show;
api('/regions').then(async regions=>{
 for(const [k,n] of TH_PROVINCES)if(regions.includes(k))el('province').add(new Option(n,k));
 if(!val('province'))throw Error('ยังไม่มีจังหวัดในความรับผิดชอบที่เปิดใช้งาน');
 el('main').hidden=false;await load();
}).catch(e=>put('msg',e.message));
})();
