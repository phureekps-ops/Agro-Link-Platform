// Rank all published lessons, including editorial additions. No requests or query logging.
(function(root){
  const compact=s=>String(s||'').normalize('NFC').toLowerCase().replace(/[\s\u200b\uFEFF*–—-]+/g,'');
  const clean=s=>compact(s).replace(/^(?:ผม|หนู|ฉัน|ดิฉัน|เรา|ช่วย|ขอวิธี|วิธีการ|วิธี|อยากจะ|อยาก|ต้องการ|จะ|ขอทราบ|อยากทราบ|วิธีใช้)+/,'')
    .replace(/(?:ต้องทำอย่างไร|ต้องทำยังไง|ทำอย่างไร|ทำยังไง|ทำไง|อย่างไร|ยังไง|ตรงไหน|ที่ไหน|ได้ไหม|หน่อย|ได้บ้าง|ครับ|ค่ะ|คะ|นะ|[?？])+$/,'');
  const products=[
    [/ข้าวเปลือก|ข้าวหอมมะลิ|ข้าวเหนียว|ข้าวเจ้า|ข้าวสด|ข้าวแห้ง|ข้าวใหม่|^ข้าว$|ขายข้าว(?!สาร|หัก|ถุง|โพด|เหนียวสุก)|มีข้าว(?!สาร|หัก|ถุง|โพด)/,'sell-paddy','coop-1yq84b5'],
    [/ข้าวสาร|ข้าวถุง/,'mill-12bf9sj','buy-rice'],
    [/ข้าวโพดเลี้ยงสัตว์|ข้าวโพดอาหารสัตว์|ข้าวโพดเมล็ด|เมล็ดข้าวโพด|ข้าวโพด(?!หวาน|อ่อน)|maize/,'sell-maize','buy-maize'],
    [/ปลายข้าว|ข้าวหัก/,'sell-broken','buy-broken'],
    [/รำข้าว|รําข้าว|รำละเอียด|รำสด|รำหยาบ/,'sell-bran','buy-bran'],
    [/มันสำปะหลังเส้น|มันเส้น|กากถั่วเหลือง|ปลาป่น|ข้าวสาลีอาหารสัตว์|ddgs/,'ricetrade-1uuib7z','feedmill-c7gx7a'],
    [/อาหารทะเล|ของทะเล|กุ้ง|ปลาหมึก|หมึก|ปลาทะเล|ปลาสด|ปลาแล่|ปูม้า|ปูทะเล|หอย|ซีฟู้ด|ซีฟู๊ด|seafood|มหาชัย|(?:ซื้อ|ขาย|สั่ง)(?:ปลา|ปู)$/,'sell-seafood','seafood'],
    [/ไก่|chicken/,'sell-chicken','chicken'],
    [/หมู|สุกร|สามชั้น|สันคอ|pork/,'sell-pork','pork'],
    [/ผัก|คะน้า|กะหล่ำ|แตงกวา|พริก|มะเขือ|ถั่วฝักยาว|vegetable/,'sell-vegetables','market-1w7ng7o'],
    [/ผลไม้|ทุเรียน|มังคุด|มะม่วง|องุ่น|ส้ม|ลำไย|กล้วย|แอปเปิ้?ล|สาลี่|แตงโม|ท้ายตู้|fruit/,'sell-fruit','fruit-tail']
  ];
  const tasks=[
    [/สมัครสมาชิก|สมัครใช้งาน|ลงทะเบียนสมาชิก|เปิดบัญชี|สร้างบัญชี|เข้าสู่ระบบ|ล็อกอิน|login|สมัครฟรี/,'start-account'],
    [/ร้องเรียน|แจ้งปัญหา|ส่งคำแนะนำ|ติดต่อเจ้าหน้าที่|เสนอแนะ/,'start-help'],
    [/เข้าอบรม|ลงทะเบียนอบรม|จองอบรม|อบรมออนไลน์|ห้องอบรม|ตารางอบรม|googlemeet/,'start-training'],
    [/ไลฟ์ขาย|ขาย.*(?:ไลฟ์|live)|เปิดไลฟ์|ถ่ายทอดสด/,'seller-65bpq'],
    [/ดูไลฟ์|ชมไลฟ์|ดูlive|ซื้อ.*ไลฟ์/,'start-live'],
    [/เปิดร้าน|สมัครร้าน|เปิดแผง|สมัครผู้ขาย|ลงทะเบียนร้าน|ตั้งร้าน/,'seller-wt3rxj'],
    [/ขายด่วน|ลดราคาด่วน|ระบายของ|นาทีทอง/,'seller-1d5xdos'],
    [/เพิ่มสินค้า|ลงสินค้า|ลงขายสินค้า|โพสต์ขาย/,'seller-11haqvh'],
    [/รับออเดอร์|รับออร์เดอร์|รับคำสั่งซื้อ|ชั่งน้ำหนัก/,'seller-1kc3e3e'],
    [/ตามของ|ติดตาม(?:สินค้า|คำสั่งซื้อ|ออเดอร์)|คืนสินค้า|ของเสียหาย|ของไม่ครบ|ของขาด|แจ้งโอน|สั่งซ้ำ|รับสินค้าแล้ว/,'market-4r3uql'],
    [/เปรียบเทียบราคา|เทียบราคา|เช็คราคา|เช็กราคา/,'consumer-1ntok04'],
    [/ต่อราคา|ต่อรองราคา/,'market-v190zp'],
    [/ai.*(?:หา|ซื้อ)|(?:หา|ซื้อ).*ai|ช่วยหาของ/,'market-hv15rt'],
    [/หลาย(?:ร้าน|แผง)|รวมส่ง/,'market-ph0m9z'],
    [/รถไถ|ไถนา|ไถดิน|ไถไร่|ไถพรวน|แทรกเตอร์|แทร็กเตอร์/,'call-tractor'],
    [/มอ(?:ร์)?เตอ(?:ร์)?ไซ(?:ค์|ด์|ด)?|มอไซ|มอไซต์|จักรยานยนต์|มอเตอไซ|ไรเดอร์|motorbike|motorcycle/,'call-motorbike'],
    [/รถเกี่ยว|โดรน|เครื่องจักร/,'farmer-1p4ooev'],
    [/จองที่พัก|หาที่พัก|จองห้องพัก|เช่ารถ|รถเช่า|โฮมสเตย์/,'consumer-zjyh1b'],
    [/เที่ยวกลับ|รถเปล่า|ขากลับ/,'logistics-1x7nsap'],
    [/จัดคิวรถ|เปิดคิวรถ|บริหารคิวรถ/,'logistics-vwp10q'],
    [/เข้าคิวรถ|ต่อคิวรถ/,'logistics-1ug1mxf'],
    [/สมัครขับรถ|ลงทะเบียนรถ|สมัคร.*ขนส่งอิสระ/,'independent-1wfm5fb'],
    
    [/ลงทะเบียนแปลง|เพิ่มแปลง|วาดแปลง|ขึ้นทะเบียนแปลง/,'farmer-1tvhns6'],
    [/กู้เงิน|ขอกู้|ขอสินเชื่อ|เงินกู้เกษตร/,'farmer-81dv2m'],
    [/ประกันพืช|ประกันภัยเกษตร|ประกันข้าว/,'farmer-42fggz'],
    [/ประมูลปุ๋ย|รวมซื้อปุ๋ย/,'coop-b7a3mq'],
    [/ซื้อปุ๋ย|สั่งปุ๋ย|ซื้อยา|ซื้ออุปกรณ์/,'farmer-1rsp0ok'],
    [/นาเปียกสลับแห้ง|เปียกสลับแห้ง|ข้าวคาร์บอนต่ำ|บันทึกระดับน้ำ|ระดับน้ำในนา|awd|alternatewettinganddrying/,'rice-awd'],
    [/รายได้ceo|ส่วนแบ่งceo/,'agent-1wd7s9g']
  ];
  const segmenter=typeof Intl!=='undefined'&&Intl.Segmenter?new Intl.Segmenter('th',{granularity:'word'}):null;
  const cache=new WeakMap();
  function index(r){
    if(!cache.has(r)) cache.set(r,[r.title,r.keywords,r.group,r.body].map(compact));
    return cache.get(r);
  }
  function search(items,query,group=''){
    const all=Array.from(items).filter(r=>!group||r.group===group);
    const raw=compact(query.slice(0,256)).replace(/carboncredits?|เครดิตคาร์บอน|คาบอนเครดิต|คาร์บอนเครดิด/g,'คาร์บอนเครดิต');
    const q=(clean(raw)||raw).replace(/logistics?|โลจิสติกส์|โลจิสติคส์|โลจิสติก|โลจิสติกซ์/g,'ขนส่ง').replace(/สหกรณ์การเกษตร|สหกรณ์เกษตร/g,'สหกรณ์');
    if(!raw)return all;
    const sell=/ขาย|ปล่อยของ|หาคนซื้อ|หาผู้ซื้อ|หาตลาด|หาที่รับซื้อ/.test(q)&&!/^รับซื้อ/.test(q);
    const buy=!sell&&/ซื้อ|^สั่ง|หาซื้อ/.test(q);
    const top=new Map();
    const boost=(id,score)=>{if(id)top.set(id,Math.max(top.get(id)||0,score))};
    for(const [re,...ids] of tasks)if(re.test(q))ids.forEach((id,i)=>boost(id,700-i));
    if(/คาร์บอน|carbon/.test(q)){
      boost('carbon-guide',1100);
      if(buy||q.includes('ตลาด'))boost('buyer-1qplmzo',1200);
      if(q.includes('สหกรณ์'))boost('coop-zb22ly',1200);
      if(q.includes('วิสาหกิจ'))boost('communityenterprise-zb22ly',1200);
      if(q.includes('กองทุน'))boost('villagefund-zb22ly',1200);
    }
    if(top.has('rice-awd'))boost('rice-awd',1300);
    if(!top.size&&/จองรถ|เรียกรถ|หารถ|รถคอก|รถกระบะ|ส่งของ|ส่งพัสดุ|ขนของ|ส่งสินค้า|ขนส่งสินค้า/.test(q)){
      boost('call-freight',710);boost('consumer-f1j46k',560);boost('farmer-gy3bb0',540);
    }
    for(const [re,s,b] of products){
      if(!re.test(q)||/ประมูล|ซื้อ.*ด่วน|ขาย.*ด่วน|แข่งราคา|ยื่นซอง/.test(q)||/ไข่ไก่|อาหารไก่|อาหารหมู|อาหารปลา|อาหารกุ้ง|ปุ๋ย|ปลูก|เลี้ยง/.test(q))continue;
      if(!buy)boost(s,sell?850:470);
      if(!sell)boost(b,buy?850:490);
    }
    if(buy&&/ข้าวหอมมะลิ|ข้าวถุง/.test(q)&&!q.includes('เปลือก'))boost('buy-rice',920);
    if(sell&&q.includes('ข้าวโพด'))boost('farmer-1olcedx',500);
    if(/ซื้อข้าวเปลือก/.test(q))boost('mill-1cf7a1r',910);
    if(/^(?:เปิด|เข้า|ระบบ)?ประมูล$|^eauction$/.test(q))boost('auction-guide',950);
    if(/ประมูล|แข่งราคา|ยื่นซอง|eauction/.test(q)){
      if(q.includes('กุ้ง')){
        const buyer=/ซื้อ|เสนอราคา|เข้าร่วม|เข้าประมูล/.test(q);
        boost('auction-pond',buyer?930:960);boost('auction-shrimp',buyer?960:930);
      }
      if(q.includes('ปุ๋ย')){
        const vendor=/ผู้ขาย|ขายปุ๋ย|เสนอราคา|ผู้จำหน่าย|ยื่นซอง/.test(q);
        boost('auction-fertilizer',vendor?930:960);boost('auction-supplier',vendor?960:930);
      }
    }
    if(/ขาย.*ด่วน|นาทีทอง|ระบายของ/.test(q))boost('flash-sell',960);
    if(/(?:รับ)?ซื้อ.*ด่วน|ด่วน.*รับซื้อ/.test(q))boost('flash-buy',1050);
    if(/รวบรวมข้าว|จัดหาข้าวสาร|จัดซื้อข้าวสาร|รวมข้าวสาร|รับซื้อข้าวสาร/.test(q))boost('rice-sourcing',1100);
    if(/^(ระบบ|บริการ|งาน)?ขนส่ง(อัจฉริยะ)?$/.test(q))boost('transport-guide',1100);
    if(q==='สหกรณ์'||q==='พอร์ทัลสหกรณ์')boost('coop-guide',1100);
    // Keep packaging orders distinct from items sold by the bag or packed in foam.
    const material=/น้ำแข็ง|น้ําแข็ง/.test(q)?'ice':/(กล่อง|ลัง|กล่องลัง)โฟม|โฟมใส่/.test(q)?'foam':/^(?:สั่งซื้อ|สั่ง|ซื้อ|ขาย|หา|มี|ขอราคา)?ถุง(?!มือ|เท้า)/.test(q)?'bags':null;
    if(material && !/ขายด่วน|ซื้อด่วน/.test(q)){
      const ids=sell?['sell-']:buy?['buy-']:['buy-','sell-'];
      ids.forEach(prefix=>boost(prefix+material,1150));
    }
    const fish=/ปลา(?!ยข้าว|ยทาง|ยเดือน|ยปี|ยแถว|หมึก|ป่น)/.test(q);
    if(sell&&!/ประมูล|ด่วน|ไลฟ์|live/.test(q)){
      if(q.includes('กุ้ง'))boost('sell-shrimp',970);
      if(q.includes('หมึก'))boost('sell-squid',970);
      if(fish)boost('sell-fish',970);
    }
    const packaging=/บรรจุภัณฑ|บรรจุพันธ์|บรรจุภัน|แพ็กเกจจิ้ง|แพ็คเกจจิ้ง|packaging|วัสดุ(?:แพ็ก|แพ็ค|บรรจุ)|อุปกรณ์(?:แพ็ก|แพ็ค)/.test(q);
    if(packaging&&!material){
      if(!buy&&!sell)boost('pack-guide',1100);
      if(!sell){boost('buy-foam',890);boost('buy-bags',890)}
      if(!buy){boost('sell-foam',890);boost('sell-bags',890)}
    }
    const machine=/โดรน|โดรณ|โดรนพ่น|ดรอน|drone/.test(q)?'call-drone':/รถเกี่ยว|รถเกียว|รถเก็บเกี่ยว|เกี่ยวข้าว|เกี่ยวข้าวโพด|harvester/.test(q)&&!q.includes('ข้าวโพด')?'call-harvester':null;
    if(machine){
      boost(machine,1080);boost('farmer-1p4ooev',690);boost('coop-dw93to',580);
      if(/รับงาน|ลงทะเบียน|ให้บริการ/.test(q))boost('machinery-1nqo5ab',1150);
    }
    const palm=/ทะลายปาล์ม|ทลายปาล์ม|ปาล์มสด|ผลปาล์ม|ปาล์มเปล่า|ปาล์มทะลาย/.test(q);
    const straw=/ฟาง(?!เห็ด)/.test(q)&&!q.includes('เห็ดฟาง');
    if((straw||palm)&&!/จอง|เรียก|เครื่อง|รถอัด/.test(q)){
      const types=straw?['straw']:/เปล่า|เก่า|ชีวมวล|หลังสกัด/.test(q)?['empty-palm']:/สด|ผลปาล์ม/.test(q)?['palm']:['palm','empty-palm'];
      for(const name of types){
        if(!sell)boost('buy-'+name,1200);
        if(!buy)boost('sell-'+name,1200);
      }
    }
    const dairy=/โคนม|วัวนม|น้ำนมดิบ|นมดิบ|ค่านม|ส่งน้ำนม|ส่งนม|dairy/.test(q);
    const milk=/นมสด|นมพาสเจอ|นมพร้อมดื่ม|นมโรงเรียน|^(ซื้อ|ขาย|สั่ง)นม$|freshmilk/.test(q);
    if(dairy)boost('dairy-member',1250);
    if(milk&&!dairy){
      if(!sell)boost('buy-milk',1200);
      if(!buy)boost('sell-milk',1200);
    }
    if(/ขายท้ายตู้/.test(q))boost('seller-pp8lfu',920);
    if(/ขายผลผลิต/.test(q))boost('farmer-1olcedx',800);
    if(/^(ขาย|ขายของ|ขายสินค้า)$/.test(q))boost('seller-11haqvh',800);
    if(/^(ซื้อ|ซื้อของ|ซื้อสินค้า|สั่งสินค้า)$/.test(q))boost('market-1w7ng7o',800);
    const words=[...new Set(segmenter?Array.from(segmenter.segment(q.slice(0,140)),x=>x.segment):query.split(/\s+/).map(compact))]
      .filter(w=>w.length>1&&!/^(มี|ให้|ที่|ใน|ของ|จาก|ไป|ทำ|เป็น|แล้ว|กับ|และ|การ|ผ่าน|ต้อง|ใช้|จะ|ได้|หา|อยาก|ต้องการ)$/.test(w));
    const results=[];
    for(const r of all){
      const [title,tags,role,body]=index(r);
      let score=top.get(r.id)||0;
      if((milk||dairy)&&!score&&!title.includes(q)&&!body.includes(q))continue;
      if((straw||palm)&&!score&&/^(sell|buy)-(straw|palm|empty-palm)$/.test(r.id))continue;
      if(packaging&&!material&&(buy||sell)&&!score&&!title.includes(q))continue;
      if(machine&&!score&&!title.includes(q)&&!body.includes(q))continue;
      if(material&&!score&&!title.includes(q)&&!tags.includes(q)&&!body.includes(q))continue;
      if(fish && !score && /ปลายข้าว/.test(title))continue;
      if(!score && title!==raw){
        if(sell && r.id.startsWith('buy-'))continue;
        if(sell && ['pork','chicken','seafood','fruit-tail','flash-buy','buyer-ld9qsg'].includes(r.id))continue;
        if(buy && (r.id==='mill-12bf9sj'||r.id.startsWith('sell-')||r.id==='flash-sell'))continue;
        if((top.has('flash-buy')||top.has('flash-sell'))&&!title.includes('ด่วน'))continue;
        if(top.has('call-freight') && !/ขนส่ง|ส่งของ|ส่งสินค้า|ขนของ/.test(title))continue;
      }
      if(title===raw||title===q)score=Math.max(1000,score);
      else if(title.includes(q))score=Math.max(score,600);
      else if(tags.includes(q))score=Math.max(score,550);
      else if(role.includes(q))score=Math.max(score,400);
      else if(body.includes(q)||body.includes(raw))score=Math.max(score,300);
      else if(words.length>1&&words.every(w=>[title,tags,role,body].some(t=>t.includes(w))))
        score=Math.max(score,100+words.filter(w=>title.includes(w)).length*20);
      if(score)results.push({r,score});
    }
    return results.sort((a,b)=>b.score-a.score).map(x=>x.r);
  }
  root.searchHandbook=search;
})(typeof window==='undefined'?globalThis:window);
