(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = AgroLinkRiceAPI;
  const rice = 'agrolink_ricetrade_session';
  const buyer = 'agrolink_buyer_session';
  const session = key => {
    try { return JSON.parse(localStorage.getItem(key) || 'null')?.access_token; }
    catch { return null; }
  };
  const token = session(rice);
  const current = () => {
    if (token && token === session(rice)) return true;
    location.reload();
    return false;
  };
  const element = (tag, label) => {
    const el = document.createElement(tag);
    el.textContent = label;
    return el;
  };
  const titles = { Mill: 'โรงสีข้าวและผู้ขายข้าวสาร', Buyer: 'ผู้รับซื้อข้าวเปลือก', FeedSupplier: 'ผู้ขายวัตถุดิบอาหารสัตว์' };
  const sections = [
    ['รับซื้อข้าวเปลือก', 'Buyer', [
      ['ประกาศราคารับซื้อ','prices'], ['เปิดรับซื้อด่วน','flash-buy'], ['ซื้อจากสหกรณ์','coop-catalog'],
      ['รับมอบผลผลิตจากเกษตรกร','deliveries'], ['สัญญารับซื้อ','procurement-contracts'], ['ตั้งจุดรับข้าวที่โรงสี','points','rice'], ['เปิดรอบจัดซื้อข้าวเปลือก','exporter','rice']]],
    ['คลังและคุณภาพ','Mill', [
      ['สต๊อกข้าวเปลือกและข้าวสาร · บันทึกความชื้น','lots'], ['คลังและจุดรวบรวม','centers'], ['ตรวจคุณภาพสินค้า','inspection']]],
    ['ขายข้าวสาร','Mill', [
      ['เสนอขายให้ผู้ส่งออก ผู้ค้าส่ง และโรงบรรจุ','market'], ['เจรจาราคา','negotiation'], ['ยืนยันยอดขายและส่งมอบ','allocations']]],
    ['ปลายข้าวและรำ','FeedSupplier', [
      ['ลงสินค้าพร้อมขายให้โรงงานอาหารสัตว์','supply'], ['ดูความต้องการและเสนอขาย','market']]],
    ['การขนส่ง','Mill', [['จัดรถตามคำสั่งขนส่ง','shipping'],['เรียกรถขนส่ง','transport-request','buyer']]],
    ['การเงิน','Mill', [['ออกใบแจ้งหนี้และติดตามการชำระเงิน','billing'],['สรุปยอดชำระ','settlement'],['ขอสินเชื่อตามใบสั่งซื้อ','finance'],['รายงานและตัวชี้วัด','reports']]]
  ];
  function showWork(has) {
    $('work').replaceChildren();
    for (const [label, role, links] of sections) {
      const card = element('article','');
      card.append(element('h2',label));
      for (const [title,page,target] of links) {
        const isBuyer = target === 'buyer' || (role === 'Buyer' && !target);
        const needed = isBuyer ? 'Buyer' : role;
        if (!has('Mill') || !has(needed)) {
          const line = element('p',title);
          line.className = 'note';
          card.append(line);
          continue;
        }
        const link = element('a',title);
        link.href = (isBuyer ? '../buyer/' : '') + 'dashboard.html?millPage=' + page;
        link.onclick = event => {
          event.preventDefault();
          if (!current()) return;
          if (isBuyer) {
            if (session(buyer) && session(buyer) !== token && !confirm('เปลี่ยนบัญชีในพอร์ทัลผู้รับซื้อเป็นบัญชีโรงสีนี้หรือไม่')) return;
            localStorage.setItem(buyer,localStorage.getItem(rice));
          }
          location.assign(link.href);
        };
        card.append(link);
      }
      if (token && (!has('Mill') || !has(role))) card.append(element('small','รอสิทธิ์ ' + titles[!has('Mill') ? 'Mill' : role]));
      if (label === 'การขนส่ง' && has('Mill') && !has('Buyer')) card.append(element('small','การเรียกรถทั่วไปใช้สิทธิ์ผู้รับซื้อ'));
      $('work').append(card);
    }
  }
  let sales = null;
  let sequence = 0;
  const fmt = value => Number(value).toLocaleString('th-TH',{minimumFractionDigits:2, maximumFractionDigits:2});
  $('cost').oninput = () => {
    const cost = $('cost');
    $('result').textContent = sales === null || !cost.value ? '' : !cost.validity.valid ? 'กรุณากรอกจำนวนเงินตั้งแต่ 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง' :
      'กำไรขั้นต้นโดยประมาณ ' + fmt((Math.round(sales*100)-Math.round(cost.valueAsNumber*100))/100) + ' บาท';
  };
  async function summary() {
    const version = ++sequence;
    const month = $('month').value;
    sales = null;
    $('cost').value = '';
    $('result').textContent = '';
    $('profit').hidden = true;
    const box = $('figures');
    box.textContent = 'กำลังตรวจสอบยอด…';
    if (!month || !$('month').validity.valid) { box.textContent = 'กรุณาเลือกเดือน'; return; }
    if (!current()) return;
    try {
      const d = await api.get('/ricetrade/mill-summary?month=' + encodeURIComponent(month));
      if (version !== sequence || !current()) return;
      const stats = element('div','');
      stats.className = 'stats';
      function tile(label, amount, unit) {
        const item = element('div',label);
        item.append(element('b',amount == null ? 'ยังไม่มีสิทธิ์ซื้อ' : fmt(amount)+' '+unit));
        stats.append(item);
      }
      tile('ซื้อสินค้า · ใบแจ้งหนี้',d.purchases,'บาท');
      tile('ขายสินค้า · ใบแจ้งหนี้',d.sales,'บาท');
      tile('ซื้อผลผลิต · ชำระแล้ว',d.settled,'บาท');
      for (const [key,label] of [['paddy','ข้าวเปลือก'],['milled','ข้าวสาร']]) {
        tile(label+' คงคลังปัจจุบัน',d.stock.find(row=>row.product_form===key)?.tons ?? 0,'ตัน');
      }
      box.replaceChildren(stats,element('small','ยอดใบแจ้งหนี้สินค้าทุกชนิดในระบบจัดซื้อคิดตามเดือนที่ออก หลังปรับยอด ไม่รวมค่าขนส่งและใบที่ยกเลิก ยอดซื้อผลผลิตแยกตามเดือนที่ชำระในระบบผู้รับซื้อ ไม่รวมยอดสองแหล่งเข้าด้วยกัน สต๊อกนับล็อตที่เปิดอยู่รวมส่วนที่จองและระงับ'));
      sales = Number(d.sales);
      $('profit').hidden = false;
    } catch { if (version === sequence) box.textContent = 'โหลดข้อมูลไม่สำเร็จ กรุณาตรวจสถานะอีกครั้ง'; }
  }
  async function load() {
    if (!current()) return;
    $('message').textContent = '';
    try {
      const data = await api.get('/organization/roles');
      if (!current()) return;
      const state = code => data.roles.find(r => r.role_type === code)?.status;
      const verified = data.entity_kyb_status === 'Verified';
      const has = code => verified && state(code) === 'Verified';
      $('identity').textContent = data.org_name;
      $('entry').hidden = true;
      $('access').hidden = false;
      if (!verified) $('message').textContent = 'ต้องผ่านการตรวจสอบองค์กรก่อนเปิดใช้บทบาท';
      $('roles').replaceChildren();
      for (const [code,title] of Object.entries(titles)) {
        const line = element('div',title);
        line.className = 'role';
        if (verified && data.requestable_roles.some(r => r.role_type === code)) {
          const ask = element('button','ขอเพิ่มบทบาท');
          ask.onclick = async () => {
            if (!current() || !confirm('ส่งคำขอเป็น'+title+' ในนาม '+data.org_name+' หรือไม่')) return;
            ask.disabled = true;
            try {
              await api.post('/organization/roles',{role_type:code});
              await load();
            } catch {
              ask.disabled = false;
              $('message').textContent = 'ส่งคำขอไม่สำเร็จ กรุณาตรวจสถานะก่อนลองใหม่';
            }
          };
          line.append(ask);
        } else {
          line.append(element('strong',has(code) ? 'ใช้งานได้' : state(code)==='Rejected' ? 'ไม่ผ่านการอนุมัติ' : state(code) ? 'รอตรวจสอบ' : 'ยังไม่เปิดใช้'));
        }
        $('roles').append(line);
      }
      showWork(has);
      $('summary').hidden = !has('Mill');
      if (has('Mill')) await summary();
    } catch {
      $('message').textContent = 'ตรวจสิทธิ์ไม่ได้ กรุณาเข้าสู่ระบบด้วยบัญชีองค์กรโรงสีอีกครั้ง';
      $('entry').hidden = false;
      $('access').hidden = $('summary').hidden = true;
      showWork(()=>false);
    }
  }
  $('month').value = new Date(Date.now()+7*3600000).toISOString().slice(0,7);
  $('month').onchange = summary;
  $('refresh').onclick = load;
  $('exit').onclick = () => {
    for (const key of [rice,buyer]) if (session(key) === token) localStorage.removeItem(key);
    location.replace('mill.html');
  };
  window.addEventListener('pageshow',e=>{ if (e.persisted) location.reload(); });
  window.addEventListener('storage',e=>{ if (!e.key || e.key===rice) location.reload(); });
  showWork(()=>false);
  if (token) { $('exit').hidden = false; load(); }
})();