'use strict';
/** ใบประกาศ NextGen Thailand Partner Academy เป็น PDF พร้อมรหัสและ QR ตรวจสอบ — ไม่มีเลขบัตร ข้อมูลติดต่อ หรือผลคัดเลือก CEO */
const PDFDocument=require('pdfkit');
const qrcode=require('qrcode-generator');
const site=()=>String(process.env.PUBLIC_SITE_URL||'https://www.agrolinkthai.com').replace(/\/+$/,'');
const font=n=>require.resolve('@fontsource/sarabun/files/sarabun-'+n+'-normal.woff');
const thDate=v=>new Date(v).toLocaleDateString('th-TH',{timeZone:'Asia/Bangkok',year:'numeric',month:'long',day:'numeric'});
module.exports=function certificatePdf(row){
 const doc=new PDFDocument({size:'A4',layout:'landscape',margin:0,info:{Title:'NextGen Thailand Partner Academy Certificate',Author:'AgroLink'}});
 for(const [k,n] of [['th','thai-400'],['la','latin-400'],['thb','thai-700'],['lab','latin-700']])doc.registerFont(k,font(n));
 const chunks=[];doc.on('data',b=>chunks.push(b));
 const done=new Promise(ok=>doc.on('end',()=>ok(Buffer.concat(chunks))));
 const W=doc.page.width,H=doc.page.height;
 // ฟอนต์แยกชุดอักษรไทยและละติน: วัดความกว้างทีละช่วงแล้วจัดกลางเอง
 const center=(s,y,size,{bold=false,color='#1d2a20'}={})=>{
  const parts=(String(s).match(/[\u0E00-\u0E7F]+|[^\u0E00-\u0E7F]+/g)||[]).map(t=>({t,f:/[\u0E00-\u0E7F]/.test(t)?(bold?'thb':'th'):(bold?'lab':'la')}));
  const width=z=>parts.reduce((n,p)=>n+doc.font(p.f).fontSize(z).widthOfString(p.t),0);
  let z=size;while(z>12&&width(z)>W-150)z-=1;
  let x=(W-width(z))/2;doc.fillColor(color);
  for(const p of parts){doc.font(p.f).fontSize(z).text(p.t,x,y,{lineBreak:false});x+=doc.widthOfString(p.t)}
 };
 doc.rect(0,0,W,H).fill('#fbfaf4');doc.lineWidth(3).strokeColor('#14532d').rect(26,26,W-52,H-52).stroke();doc.lineWidth(0.8).strokeColor('#c9a227').rect(35,35,W-70,H-70).stroke();
 center('AGROLINK  /  NEXTGEN THAILAND PARTNER ACADEMY',72,13,{bold:true,color:'#14532d'});
 center('ใบรับรองการผ่านหลักสูตร',108,32,{bold:true,color:'#14532d'});
 center('ขอมอบให้แก่',170,15,{color:'#55605a'});
 center(row.learner,196,30,{bold:true});
 center('ผ่านการเรียนหลักสูตร CEO จังหวัดครบ 12 บท ผลสอบ '+row.score+' / 12 คะแนน',256,16);
 center('ออกเมื่อ '+thDate(row.issued),284,15);
 const url=site()+'/nextgen77/verify.html?id='+row.certificate,qr=qrcode(0,'M');qr.addData(url);qr.make();
 const n=qr.getModuleCount(),size=112,cell=size/n,qx=(W-size)/2,qy=324;doc.fillColor('#000');
 for(let r=0;r<n;r+=1)for(let c=0;c<n;c+=1)if(qr.isDark(r,c))doc.rect(qx+c*cell,qy+r*cell,cell+0.15,cell+0.15).fill();
 center('สแกนเพื่อตรวจสอบใบประกาศ',qy+size+8,11,{color:'#55605a'});center('เลขที่ '+row.certificate,qy+size+25,11,{color:'#55605a'});
 center('รับรองผลการเรียนเท่านั้น การแต่งตั้ง CEO จังหวัดต้องผ่านการพิจารณาแยกต่างหาก',H-72,12,{color:'#55605a'});
 doc.end();return done;
};
