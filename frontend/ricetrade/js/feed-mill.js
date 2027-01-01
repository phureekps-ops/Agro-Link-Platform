(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = AgroLinkRiceAPI;
  const key = 'agrolink_ricetrade_session';
  const read = k => {
    try { return JSON.parse(localStorage.getItem(k) || 'null')?.access_token; }
    catch { return null; }
  };
  const palm = location.pathname?.endsWith('/palm-mill.html');
  const token = read(key) || (palm || location.pathname?.endsWith('/produce-plant.html') ? api.getSession()?.access_token : null);
  const current = () => {
    if (token && token === read(key)) return true;
    location.reload();
    return false;
  };
  const starch = location.pathname?.endsWith('/starch-mill.html');
  const produce = location.pathname?.endsWith('/produce-plant.html');
  const processor = palm || starch || produce;
  const salesLinks = palm ? ['sellOil','sellMeal'] : produce ? ['sellCanned','sellFrozen','sellPickled','sellDried'] : ['sellStarch','sellPulp'];
  const salesRole = (palm || produce) ? 'InputSupplier' : 'FeedSupplier';
  const groups = [
    ['โรงงานและแผนจัดซื้อ', ['points','โรงงาน กำลังผลิต และจุดรับสินค้า'], ['forecast','แผนความต้องการรายเดือน'], ['prices','ราคาตลาดย้อนหลัง']],
    ['จัดหาวัตถุดิบ', ['sources','ค้นหาผู้ขายและปริมาณพร้อมขาย'], ['exporter',palm?'รับซื้อปาล์มสดและเปรียบเทียบข้อเสนอ':starch?'เปิดรับซื้อมันสำปะหลังสดและเปรียบเทียบข้อเสนอ':'เปิดรับซื้อและเปรียบเทียบข้อเสนอ'], ['negotiation','เจรจาราคาและเงื่อนไข']],
    ['สัญญาและใบสั่งซื้อ', ['frameworks','สัญญาระยะยาวและสั่งเป็นงวด'], ['masterpo','ใบสั่งซื้อหลัก']],
    ['ตรวจรับและคุณภาพ', ['inspection','งานตรวจคุณภาพโดยผู้ตรวจภายนอก'], ['exporter','ติดตามการส่งมอบและตรวจรับตามรอบ',{view:'rounds'}]],
    ['ขนส่งและคิวรถ', ['shipping','จัดการคำสั่งขนส่ง'], ['dock','จองคิวรถเข้าโรงงานและลงสินค้า']],
    ['การเงินและรายงาน', ['billing','ใบแจ้งหนี้และชำระเงิน'], ['settlement','สรุปยอดชำระ'], ['reports','รายงานการจัดซื้อและตัวชี้วัด']]
  ];
  const node = (tag,content) => {
    const el = document.createElement(tag);
    el.textContent = content;
    return el;
  };
  function link(page,title,more) {
    const el = node('a',title);
    const q = new URLSearchParams({feedPage:page,...more});
    if (processor) q.set('factory',palm?'palm':produce?'produce':'starch');
    if ($('material').value) q.set('material',$('material').value);
    el.href = 'dashboard.html?' + q;
    el.onclick = () => current();
    return el;
  }
  function showTools(enabled) {
    $('work').replaceChildren();
    groups.forEach(([title,...items],index) => {
      const card = node('article','');
      card.append(node('small','0'+(index+1)),node('h2',title));
      for (const [page,label,more] of items) card.append(enabled ? link(page,label,more) : node('p',label));
      $('work').append(card);
    });
  }
  let plan = null;
  let month = '';
  let millCount = null;
  let rounds = null;
  const fmt = value => Number(value).toLocaleString('th-TH',{maximumFractionDigits:2});
  const states = {open:'เปิดรับราคา', pending_approval:'รออนุมัติ', pending_exporter:'รอโรงงานตอบรับ', allocating:'รอยืนยันการจัดสรร', awaiting_mills:'รอผู้ขายยืนยัน',completed:'ออกเอกสารแล้ว',cancelled:'ยกเลิก'};
  function display() {
    const id = $('material').value;
    const quick = $('quick');
    quick.replaceChildren();
    if (id) {
      quick.append(link('exporter',palm?'เปิดรับซื้อปาล์มสด':'เปิดรับซื้อ'),link('sources','ค้นหาผู้ขาย'),link('prices','ดูราคา'),link('forecast','วางแผน'));
      const forecasts = plan?.filter(f=>f.commodity_id===id && f.forecast_month===month && ['approved','published'].includes(f.status));
      $('plan').textContent = !forecasts ? 'โหลดแผนจัดซื้อไม่ได้' : 'แผนที่อนุมัติหรือเผยแพร่แล้ว เดือน '+month+' · '+
        (forecasts.length ? fmt(forecasts.reduce((sum,f)=>sum+Number(f.est_tons),0))+' ตัน' : 'ยังไม่มีแผน');
    } else {
      $('plan').textContent = 'ไม่พบรายการวัตถุดิบที่เปิดใช้งาน กรุณาอัปเดตอีกครั้ง';
    }
    const box = $('rounds');
    const rows = rounds?.filter(r=>r.my_role==='exporter' && (processor ? !!id && r.commodity_id===id : r.commodity_domain==='feed' && (!id || r.commodity_id===id)));
    box.replaceChildren();
    if (!rows) box.textContent='โหลดรอบจัดซื้อไม่ได้';
    else if (!rows.length) box.textContent='ยังไม่พบรอบจัดซื้อวัตถุดิบนี้ในรายการล่าสุด';
    else for (const r of rows.slice(0,5)) {
      const row = node('div','');
      const title = node('b',''); title.append(link('exporter',r.round_no+' · '+r.product_description,{round:r.round_id})); row.append(title,node('span',(r.is_scheduled?'รอเปิดรับราคา':states[r.status]||r.status)+' · '+fmt(r.quantity)+' '+(r.quantity_unit==='ton'?'ตัน':r.quantity_unit)+' · '+r.offer_count+' ข้อเสนอ'));
      box.append(row);
    }
    box.append(link('exporter','ไปที่รอบจัดซื้อทั้งหมด →',{view:'rounds'}));
    showTools(!processor || !!id);
  }
  async function dashboard() {
    const now = new Date(Date.now()+7*3600000);
    now.setUTCDate(1);
    now.setUTCMonth(now.getUTCMonth()+1);
    month = now.toISOString().slice(0,7);
    const paths = ['commodities','factories','forecasts?year='+month.slice(0,4),'rounds/mine'];
    const [catalog,plants,forecasts,orders] = await Promise.all(paths.map(p=>api.get('/ricetrade/'+p).catch(()=>null)));
    if (!current()) return;
    const select = $('material');
    const old = select.value;
    select.replaceChildren();
    const materials = (catalog||[]).filter(c=>palm ? c.code==='PRODUCE-PALM-FFB' : produce ? ['PRODUCE-VEG','PRODUCE-FRUIT'].includes(c.code) : starch ? c.code==='CASSAVA-FRESH' : c.domain==='feed');
    for (const item of materials) select.add(new Option(item.name_th,item.commodity_id));
    if (materials.some(c=>c.commodity_id===old)) select.value=old;
    plan=forecasts;
    rounds=orders;
    millCount=plants?.filter(f=>f.active && f.factory_type===(processor?'processing_plant':'feed_mill')).length;
    $('status').textContent=millCount==null ? 'โหลดข้อมูลจุดรับสินค้าไม่ได้' : millCount ? 'จุดรับสินค้าประเภทโรงงานอาหารสัตว์ที่เปิดอยู่ '+millCount+' แห่ง' : 'เพิ่มจุดรับสินค้า แล้วบันทึกประเภทโรงงานอาหารสัตว์เพื่อให้แสดงทางเข้าอัตโนมัติเมื่อเข้าสู่ระบบครั้งต่อไป';
    if (processor && millCount!=null) $('status').textContent=millCount ? 'จุดรับสินค้าประเภทโรงงานแปรรูปที่เปิดอยู่ '+millCount+' แห่ง' : 'เพิ่มจุดรับสินค้าและเลือกประเภทโรงงานแปรรูป';
    $('status').append(' ',link('points','จัดการโรงงานและจุดรับสินค้า →'));
    if(starch) window.FreshPrices?.enable(current);
    const today = !processor && await window.FactoryToday?.load($('org').textContent); // โรงงานวันนี้ (โรงงานอาหารสัตว์)
    if (!current()) return;
    if (!processor) { $('hero').hidden=$('account').hidden=!!today; $('menuTitle').hidden=!today; }
    $('workspace').hidden=!!today;
    $('examples').hidden=true;
    display();
  }
  function resetSales() {
    for (const id of [...salesLinks,'askSales']) $(id).hidden=true;
    $('salesStatus').textContent='เข้าสู่ระบบเพื่อตรวจสอบสิทธิ์ผู้ขาย';
  }
  async function sales(org, verified) {
    const state = org.roles.find(r=>r.role_type===salesRole)?.status;
    const me = verified ? await api.get('/ricetrade/me').catch(()=>null) : null;
    if (!current()) return;
    if (verified && me?.roles?.supplier && !me.staff) {
      for (const id of salesLinks) {
        $(id).hidden=false;
        $(id).onclick=current;
      }
      $('salesStatus').textContent='เลือกสินค้าเพื่อประกาศขาย หรือจัดการประกาศเดิมของโรงงาน';
      return;
    }
    $('askSales').hidden=!(verified && !state && org.requestable_roles.some(r=>r.role_type===salesRole));
    $('salesStatus').textContent=!verified ? 'รอผลตรวจสอบองค์กรก่อนเปิดขาย' :
      state==='Rejected' ? 'คำขอผู้ขายไม่ผ่านการอนุมัติ โปรดติดต่อทีมงาน' :
      state==='Verified' ? 'ตรวจสอบสิทธิ์ผู้ขายไม่ได้ กรุณาลองอีกครั้ง' :
      state ? 'กำลังตรวจสอบคำขอผู้ขาย' : 'ขอเพิ่มบทบาทผู้ขายในบัญชีเดิม เมื่ออนุมัติแล้วจึงลงประกาศได้';
  }
  if (processor) $('askSales').onclick=async()=>{
    if (!current() || !confirm(((palm||produce)?'ส่งคำขอบทบาทผู้จำหน่ายสินค้าให้ ':'ส่งคำขอบทบาทผู้ขายวัตถุดิบอาหารสัตว์ให้ ')+$('org').textContent+' หรือไม่')) return;
    $('askSales').disabled=true;
    try { await api.post('/organization/roles',{role_type:salesRole}); await load(); }
    catch { $('salesStatus').textContent='ส่งคำขอไม่สำเร็จ กรุณาตรวจสอบสถานะอีกครั้ง'; }
    finally { $('askSales').disabled=false; }
  };
  async function load() {
    if (processor) { resetSales(); window.FreshPrices?.reset(); }
    if (!current()) return;
    $('request').hidden=true;
    $('workspace').hidden=true;
    if (!processor) { $('today').hidden=$('menuTitle').hidden=true; $('hero').hidden=$('account').hidden=false; }
    $('examples').hidden=false;
    $('reload').disabled=true;
    $('status').textContent='กำลังตรวจสิทธิ์ขององค์กร…';
    showTools(false);
    try {
      const org = await api.get('/organization/roles');
      if (!current()) return;
      $('entry').hidden=true;
      $('org').textContent=org.org_name;
      const role=org.roles.find(r=>r.role_type==='Buyer');
      const verified=org.entity_kyb_status==='Verified';
      if (processor) { await sales(org, verified); if (!current()) return; }
      if (verified && role?.status==='Verified') { await dashboard(); return; }
      $('request').hidden=!(verified && org.requestable_roles.some(r=>r.role_type==='Buyer'));
      $('status').textContent=!verified?'รอผลตรวจสอบองค์กร':role?.status==='Rejected'?'บทบาทผู้รับซื้อไม่ผ่านการอนุมัติ โปรดติดต่อทีมงาน':role?'อยู่ระหว่างตรวจสอบบทบาทผู้รับซื้อ':'ขอเพิ่มบทบาทผู้รับซื้อในบัญชีนี้เพื่อเริ่มจัดซื้อ';
    } catch {
      $('entry').hidden=false;
      $('status').textContent='ตรวจสอบบัญชีไม่ได้ กรุณาเข้าสู่ระบบด้วยบัญชีองค์กรอีกครั้ง';
    } finally { $('reload').disabled=false; }
  }
  $('request').onclick=async()=>{
    if (!current() || !confirm('ส่งคำขอบทบาทผู้รับซื้อให้ '+$('org').textContent+' หรือไม่')) return;
    $('request').disabled=true;
    try { await api.post('/organization/roles',{role_type:'Buyer'}); await load(); }
    catch { $('status').textContent='ส่งคำขอไม่สำเร็จ โปรดตรวจสถานะก่อนลองใหม่'; }
    finally { $('request').disabled=false; }
  };
  $('exit').onclick=()=>{
    for (const k of [key,'agrolink_buyer_session']) if (read(k)===token) localStorage.removeItem(k);
    location.replace(palm?'palm-mill.html':produce?'produce-plant.html':starch?'starch-mill.html':'feed-mill.html');
  };
  $('reload').onclick=$('refresh').onclick=load;
  $('material').onchange=display;
  window.addEventListener('storage',e=>{ if (!e.key || e.key===key) location.reload(); });
  window.addEventListener('pageshow',e=>{ if(e.persisted) location.reload(); });
  showTools(false);
  if (token) { $('exit').hidden=$('reload').hidden=false; load(); }
})();