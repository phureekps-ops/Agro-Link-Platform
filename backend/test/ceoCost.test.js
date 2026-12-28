'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bill,rate,split,compute}=require('../src/lib/ceoCost');
const rule={vat:700,wht:300};
const a={id:'A',start:'2027-01',income:50000000,credits:{image:100000},budget:1000000,inTax:rule,outTax:rule};
const item={ref:'B1',service:'image',scene:'sat',scope:'AOI-1',criteria:'clear',license:'L',rights:true,detail:'invoice',unit:'rai',gross:1200000,vat:0,discount:0,
 items:[{id:'A',weight:600},{id:'B',weight:300},{id:'C',weight:300}]};
const by=x=>({...bill({...item,...x},['A','B','C']),accepted:true});
test('age tiers and rounding',()=>{
 assert.deepEqual([1,3,4,6,7].map(rate),[0,0,300,300,500]);
 assert.deepEqual(split(10000,['B','C','A'].map(id=>({id,weight:1}))).map(r=>r.amount),[3334,3333,3333]);
});
test('shared satellite, service credits, local expenses and two-way tax example',()=>{
 const sole=[{id:'A',weight:1}];
 const bills=[by({}),by({service:'analysis',gross:300000}),by({service:'ai',gross:1000000,items:sole}),by({service:'local',gross:11000000,items:sole})];
 const r=compute(a,bills,'2027-07');
 assert.deepEqual([r.used,r.total,r.before,r.operating,r.incoming.net,r.outgoing.net,r.transfer],[750000,4150000,45850000,34850000,52000000,4316000,47684000]);
 assert.equal(compute({...a,inTax:null},bills,'2027-07').transfer,null);
 assert.equal(compute({...a,holds:{B1:'check'}},bills,'2027-07').transfer,null);
});
test('free imagery, missing authorization, duplicate weights',()=>{
 assert.throws(()=>by({free:true}));assert.throws(()=>by({rights:false}));assert.throws(()=>by({items:[item.items[0],item.items[0]]}));
 assert.equal(by({free:true,gross:0}).total,0);
});
test('reservations are not charges and losses cannot debit another contract',()=>{
 const r=compute({...a,income:0,inTax:{vat:0,wht:0},outTax:{vat:0,wht:0}},[bill(item,['A','B','C']),by({service:'sms',items:[{id:'A',weight:1}],gross:80000})],'2027-07');
 assert.deepEqual([r.reserved,r.admin,r.transfer,r.due],[600000,0,0,80000]);
});
test('same image covers overlapping plots once, zero weight is rejected',()=>{
 const solo=id=>[{id,weight:1}];
 const result=by({items:[],fragments:[
  {key:'A',area:550,users:solo('A')},{key:'B',area:250,users:solo('B')},
  {key:'C',area:300,users:solo('C')},{key:'AB',area:100,users:[...solo('A'),...solo('B')]}
 ]});
 assert.deepEqual(result.shares.map(s=>s.weight),[600,300,300]);
 assert.deepEqual(result.shares.map(s=>s.amount),[600000,300000,300000]);
 assert.throws(()=>split(100,[{id:'A',weight:0}]));
});
test('central costs do not reduce the CEO payout, one monthly credit per service',()=>{
 const bills=[by({service:'staff',central:true,items:[]}),by({}),by({scene:'other'})];
 const r=compute(a,bills,'2027-07');
 assert.equal(r.lines.length,3);
 assert.equal(r.total,2500000+1100000);
 assert.equal(r.lines[2].credit,0);
});
