(() => {
 const root=document.getElementById('carrierReview'),api=AgroLinkAdminAPI,path='/admin/multimodal/carriers';
 const names={rail:'รถไฟ',ocean:'สายการเดินเรือ',air:'สายการบิน'};
 const states={pending:'รอตรวจ',approved:'อนุมัติแล้ว',suspended:'ระงับ'};
 async function load(){
   root.textContent='กำลังโหลด…';
   try{
     const {items}=await api.get(path);
     root.textContent=items.length?'ตรวจเอกสารและสิทธิ์ให้บริการก่อนอนุมัติแต่ละประเภท':'ยังไม่มีคำขอ';
     for (const r of items){
       const row=document.createElement('p');
       row.textContent=[r.org_name,names[r.mode],r.reference,states[r.state]].join(' · ')+' ';
       const b=document.createElement('button'),state=r.state==='approved'?'suspended':'approved';
       b.className='btn btn-ghost';b.style.width='auto';b.textContent=state==='approved'?'อนุมัติ':'ระงับ';
       b.onclick=async()=>{
         if(!confirm(b.textContent+' '+names[r.mode]+' ของ '+r.org_name+' หรือไม่'))return;
         b.disabled=true;
         try{await api.post(path+'/review',{mode:r.mode,org_id:r.org_id,state,previous:r.state});await load();}
         catch{b.disabled=false;alert('บันทึกไม่สำเร็จ กรุณาโหลดรายการใหม่');}
       };
       row.append(b);root.append(row);
     }
   }catch{root.textContent='ไม่สามารถโหลดคำขอได้';}
 }
 document.getElementById('reviewCarriers').onclick=load;
})();
