const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const ctx={window:{AgroLinkHowTo:{},location:{pathname:'/handbook.html'}},document:{readyState:'loading',addEventListener(){}}};
for(const name of ['js/how-to-portals','agent/js/how-to-ceo','js/handbook','js/handbook-search'])
  runInNewContext(fs.readFileSync(path.join(__dirname,'../'+name+'.js'),'utf8'),ctx);
const {bookLessons,searchHandbook}=ctx.window;
const find=(q,g)=>searchHandbook(bookLessons.values(),q,g);
const cases={
 'buy-milk':['ซื้อนมสด','สั่งนมสด','ซื้อนมพาสเจอร์ไรส์'],
 'sell-milk':['ขายนมสด','อยากขายนมสด','ขายนมพร้อมดื่ม'],
 'dairy-member':['โคนม','วัวนม','ค่านม','น้ำนมดิบ','ขายน้ำนมดิบ','ส่งนม','dairy'],
 'carbon-guide':['คาร์บอนเครดิต','คาร์บอน เครดิต','Carbon Credit','carboncredit','CARBON CREDITS','Carbon-Credit','เครดิตคาร์บอน'],
 'rice-awd':['นาเปียกสลับแห้ง','ทำนาเปียกสลับแห้ง','เปียกสลับแห้ง','AWD','ข้าวคาร์บอนต่ำ','บันทึกระดับน้ำในนา','Alternate Wetting and Drying'],
 'buyer-1qplmzo':['ซื้อ Carbon Credit','ซื้อคาร์บอนเครดิต'],
 'coop-zb22ly':['คาร์บอนเครดิตสหกรณ์'],
 'buy-straw':['ซื้อฟาง','ซื้อฟางข้าว','ซื้อฟางอัดก้อน'],'sell-straw':['ขายฟางข้าว','ขายฟาง','ขายฟางอัดก้อน'],
 'buy-palm':['ซื้อทะลายปาล์มสด'],'sell-palm':['ขายทะลายปาล์มสด'],
 'buy-empty-palm':['ซื้อทะลายปาล์มเปล่า'],'sell-empty-palm':['ขายทะลายปาล์มเปล่า'],
 'pack-guide':['บรรจุภัณฑ์','packaging','วัสดุแพ็กสินค้า'],
 'call-drone':['โดรน','จองโดรน','เรียกโดรน','drone'],
 'call-harvester':['รถเกี่ยว','เรียกรถเกี่ยว','จองรถเกี่ยวข้าว','เกี่ยวข้าว'],
 'sell-maize':['ขายข้าวโพด','ขายข้าวโพดเลี้ยงสัตว์','มีข้าวโพดอยากขาย'],
 'sell-bran':['ขายรำข้าว','ขายรำละเอียด'],'sell-broken':['ขายปลายข้าว','ขายข้าวหัก'],
 'buy-rice':['ซื้อข้าวสาร','สั่งซื้อข้าวสาร','ซื้อข้าวหอมมะลิ'],
 'buy-maize':['ซื้อข้าวโพดเลี้ยงสัตว์','ซื้อข้าวโพด','ซื้อข้าวโพดอาหารสัตว์'],
 'buy-broken':['ซื้อปลายข้าว','ซื้อข้าวหัก'],'buy-bran':['ซื้อรำข้าว','ซื้อรำละเอียด'],
 'rice-sourcing':['รวบรวมข้าวสาร','รวมข้าวสาร','จัดซื้อข้าวสาร'],
 'transport-guide':['ขนส่ง','Logistics','logistics','LOGISTICS','โลจิสติกส์'],
 'coop-guide':['สหกรณ์การเกษตร','สหกรณ์','สหกรณ์เกษตร'],
 'auction-guide':['ประมูล','เปิดประมูล'],'auction-pond':['ประมูลกุ้ง','เปิดประมูลกุ้ง'],
 'auction-shrimp':['ประมูลซื้อกุ้ง','เสนอราคาประมูลกุ้ง'],'auction-fertilizer':['ประมูลปุ๋ย','เปิดประมูลซื้อปุ๋ย'],
 'auction-supplier':['เสนอราคาประมูลปุ๋ย'],'flash-sell':['ประกาศขายด่วน','ประกาศขายกุ้งด่วน'],
 'flash-buy':['ประกาศซื้อด่วน','ประกาศรับซื้อด่วน'],
 'sell-seafood':['ขายอาหารทะเล'],
 'sell-shrimp':['ขายกุ้ง','อยากขายกุ้ง'],'sell-squid':['ขายหมึก','ขายปลาหมึก'],'sell-fish':['ขายปลา','ขายปลาแล่'],
 'buy-ice':['ซื้อน้ำแข็ง','ซื้อน้ำแข็งหลอด'],'sell-ice':['ขายน้ำแข็ง','ขายน้ำแข็งเกล็ด'],
 'buy-foam':['ซื้อลังโฟม','ซื้อกล่องโฟม'],'sell-foam':['ขายลังโฟม','ขายกล่องโฟม'],
 'buy-bags':['ซื้อถุง','ซื้อถุงพลาสติก'],'sell-bags':['ขายถุง','ขายถุงใส่อาหาร'],
 'sell-chicken':['ขายไก่','มีไก่สดอยากขาย'],
 'sell-pork':['ขายหมู','ขายเนื้อหมู','ขายหมูสามชั้น'],
 'sell-fruit':['ขายผลไม้','ขายทุเรียน','มีมะม่วงต้องการขาย'],
 'sell-vegetables':['ขายผัก','มีผักต้องการขาย','ขายคะน้า'],
 'sell-paddy':['ขายข้าวเปลือก','อยากขายข้าว','ขายข้าวหอมมะลิ','มีข้าวอยากขาย'],
 'call-tractor':['เรียกรถไถ','จองรถไถ','ต้องการรถไถนา','เรียก รถ ไถ'],
 'call-motorbike':['เรียกมอร์เตอร์ไซค์','เรียกมอเตอร์ไซค์','เรียกมอไซค์','เรียกรถมอเตอร์ไซค์ส่งของ','เรียกวินมอไซค์'],
 'call-freight':['เรียกรถขนของ','จองรถ','เรียกรถขนส่งสินค้า'],
 'start-account':['สมัครสมาชิก','อยากสมัครสมาชิกทำยังไงครับ','เข้าสู่ระบบ'],
 'start-training':['เข้าอบรม','ลงทะเบียนอบรม'],
 'seller-wt3rxj':['เปิดร้าน','อยากเปิดแผง'],
 'farmer-81dv2m':['อยากกู้เงิน'],
 chicken:['ซื้อไก่','ซื้อ ไก่'],pork:['ซื้อหมู','สั่งซื้อหมู'],seafood:['ซื้ออาหารทะเล','ซื้อกุ้ง'],
 'fruit-tail':['ซื้อผลไม้ท้ายตู้'],'mill-1cf7a1r':['ซื้อข้าวเปลือก'],'mill-12bf9sj':['ขายข้าวสาร']
};
for(const [key,queries] of Object.entries(cases))for(const q of queries)assert.equal(find(q)[0]?.id,key,q);
assert.equal(find('ขายหมู','เกษตรกร').length,0);
assert.equal(find('zzzzzzz').length,0);
assert.equal(find('').length,bookLessons.size);
for(const r of bookLessons.values())assert(find(r.title).some(x=>x.id===r.id),r.title);
console.log(bookLessons.size,'lessons',Object.values(cases).flat().length,'queries passed');
assert.deepEqual(find('ขนส่ง').map(r=>r.id),find('Logistics').map(r=>r.id));
assert(!find('ขายปลา').some(x=>x.title.includes('ปลายข้าว')));
for(const [q,prefix] of [['ซื้อบรรจุภัณฑ์','buy-'],['ขายบรรจุภัณฑ์','sell-']])assert(find(q).length===2&&find(q).every(r=>r.id.startsWith(prefix)));

for(const [q,prefix] of [['ซื้อทะลายปาล์ม','buy-'],['ขายทะลายปาล์ม','sell-']]){
 const results=find(q).slice(0,2);
 assert(results.some(r=>r.id===prefix+'palm')&&results.some(r=>r.id===prefix+'empty-palm'));
}

assert.deepEqual(find('คาร์บอนเครดิต').map(x=>x.id),find('Carbon Credit').map(x=>x.id));
