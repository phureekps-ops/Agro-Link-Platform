'use strict';
// Sandbox only. Money is integer satang, percentages are basis points.
const services = ['cloud','staff','ai','sms','maps','storage','image','analysis','local','marketing'];
const check=(ok,msg='invalid_cost')=>{if(!ok)throw Object.assign(new Error(msg),{status:422,body:{error:msg}});};
const string=(s,n=100)=>{check(typeof s==='string' && s.trim().length && s.length<=n);return s.trim();};
function number(n,max=1000000000000){check(Number.isSafeInteger(n)&&n>=0&&n<=max);return n;}
const sum=a=>a.reduce((s,n)=>s+n,0);
const percent=(n,r)=>Number((BigInt(number(n,Number.MAX_SAFE_INTEGER))*BigInt(number(r,10000))+5000n)/10000n);
function months(period,start){
 const serial=x=>Number(x.slice(0,4))*12+Number(x.slice(5,7));
 return serial(period)-serial(start)+1;
}
function rate(age){check(age>=1);return age<=3?0:age<=6?300:500;}
function split(total,items){
 number(total);check(items.length>0&&items.length<=200,'no_weight');
 const weights=items.map(x=>BigInt(number(x.weight)));
 const denom=weights.reduce((a,b)=>a+b,0n);
 check(denom>0n&&new Set(items.map(x=>x.id)).size===items.length,'no_weight');
 const rows=items.map((x,i)=>{
   const raw=BigInt(total)*weights[i];
   return {id:x.id,weight:x.weight,amount:Number(raw/denom),frac:raw%denom};
 });
 const left=total-sum(rows.map(x=>x.amount));
 rows.sort((x,y)=>x.frac===y.frac?x.id.localeCompare(y.id):x.frac>y.frac?-1:1);
 return rows.map(({frac,...x},i)=>({...x,amount:x.amount+(i<left?1:0)}));
}
function bill(input,ids){
 const {service,ref,gross,vat,discount,items}=input;
 check(!input.central||input.central===true);
 check(service!=='local'||!input.central);
 check(services.includes(service)&&Array.isArray(items)&&items.length<=200);
 const total=number(gross)-number(vat)-number(discount);
 check(total>=0,'invalid_total');
 const satellite=['image','analysis'].includes(service);
 const central=['staff','marketing'].includes(service)||input.central===true;
 check(!central||!items.length);
 // Optional non-overlapping area fragments, each listing its beneficiaries.
 // Weights are supplied by the validated survey; a shared fragment is counted once.
 let weights=items;
 if(input.fragments!==undefined){
  check(satellite&&!central&&!items.length&&Array.isArray(input.fragments)&&input.fragments.length<=500);
  const seen=new Set(),areas=new Map();
  for(const fragment of input.fragments){
   check(fragment&&typeof fragment==='object');const key=string(fragment.key);
   check(!seen.has(key)&&Array.isArray(fragment.users)&&fragment.users.every(x=>x&&typeof x.id==='string')&&number(fragment.area)>0,'no_weight');
   seen.add(key);
   for(const share of split(fragment.area,fragment.users)){
    check(ids.includes(share.id)&&share.weight>0);
    areas.set(share.id,(areas.get(share.id)||0)+share.amount);
   }
  }
  weights=Array.from(areas,([id,weight])=>({id,weight}));
 }
 const shares=central?[]:split(total,weights);
 check(shares.every(x=>ids.includes(x.id)&&x.weight>0),'invalid_owner');
 check(service!=='local'||shares.length===1);
 const row={ref:string(ref),service,gross,vat,discount,total,central,shares,unit:string(input.unit,32),
  detail:string(input.detail,300),satellite,accepted:!satellite,approvals:[],void:false};
 if(satellite){
  row.scene=string(input.scene);row.scope=string(input.scope,240);
  row.license=string(input.license,160);row.criteria=string(input.criteria,180);
  row.free=input.free===true;
  check(!row.free||service!=='image'||gross===0,'free_image');

  check(input.rights===true,'no_rights');
 }
 return row;
}
function tax(base,rules){
 if(!rules||rules.pending||base<0)return null;
 const vat=percent(base,rules.vat),wht=percent(base,rules.wht);
 return {base,vat,wht,gross:base+vat,net:base+vat-wht};
}
function compute(o,bills,period){
 const age=months(period,o.start),bps=rate(age),base=o.income;
 const admin=percent(base,bps);
 const lines=[{ref:'@admin',service:'admin',amount:admin,credit:0,net:admin}];
 let reserved=0,used=0,local=0;
 const remaining={...o.credits};
 for(const b of bills){
  if(b.void)continue;
  const share=b.shares.find(x=>x.id===o.id);
  if(!share)continue;
  if(b.service==='local'){local+=share.amount;continue;}
  if(b.satellite){
   if(!b.accepted){reserved+=share.amount;continue;}
   used+=share.amount;
  }
  const credit=Math.min(share.amount,remaining[b.service]||0);
  remaining[b.service]=(remaining[b.service]||0)-credit;
  lines.push({ref:b.ref,service:b.service,weight:share.weight,unit:b.unit,amount:share.amount,credit,net:share.amount-credit});
 }
 const total=sum(lines.map(l=>l.net)),before=base-total;
 check(Number.isSafeInteger(total)&&total<=100000000000000&&base<=100000000000000);
 const held=sum(lines.filter(l=>o.holds?.[l.ref]).map(l=>l.net));
 const incoming=tax(base,o.inTax),outgoing=tax(total-held,o.outTax);
 const delta=incoming&&outgoing?incoming.net-outgoing.net:null;
 return {age,bps,base,admin,lines,total,local,held,before,operating:before-local,
  previewTransfer:delta===null?null:Math.max(0,delta),
  reserved,used,remaining,incoming,outgoing,transfer:delta===null||held?null:Math.max(0,delta),
  due:delta===null||held?null:Math.max(0,-delta),available:base-(total-held),
  warning:used+reserved>o.budget?'over':used+reserved>0&&(used+reserved)*5>=o.budget*4?'near':''};
}
module.exports={bill,compute,split,rate,tax,percent,services,number,string,check};
