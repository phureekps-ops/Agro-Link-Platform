(() => {
  const key = 'agrolink_shipping_session';
  const byId = id => document.getElementById(id);
  const actions = byId('actions'), area = byId('workspace'), status = byId('status');
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const link = (title, page, cls) => {
    const a = el('a', title, cls);
    a.href = 'multimodal.html?as=shipping#' + page;
    return a;
  };
  let session;
  try { session = JSON.parse(localStorage.getItem(key)); } catch { return; }
  if (!session?.access_token) return;
  const account = byId('account');
  account.textContent = 'ออกจากพอร์ทัลชิปปิ้ง';
  account.href = 'shipping.html';
  account.onclick = () => localStorage.removeItem(key);
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  async function get(path) {
    const r = await fetch(API_BASE + '/api/v1/multimodal/' + path, {
      headers: {Authorization: 'Bearer ' + session.access_token}, cache: 'no-store'
    });
    if (r.status === 401) {
      localStorage.removeItem(key);
      location.replace('login.html?next=shipping');
      throw Error();
    }
    if (!r.ok) throw Error(r.status === 403 ? 'กรุณาใช้บัญชีเจ้าขององค์กรที่มีสิทธิ์' : '');
    return r.json();
  }
  const num = v => Number(v).toLocaleString('th-TH', {maximumFractionDigits: 2});
  // สินค้า น้ำหนัก ตู้ และอุณหภูมิ ในหนึ่งบรรทัด
  function cargo(r) {
    const c = r.cargo;
    if (!c || !c.names.length) return '';
    const temp = !c.temp ? '' : c.temp.length ? 'คุม ' + num(c.temp[0]) + ' ถึง ' + num(c.temp[1]) + '°C' : 'มีสินค้าคุมอุณหภูมิ';
    return [c.names.join(', ') + (c.more ? ' และอีก ' + c.more + ' รายการ' : ''), c.weight_kg ? num(c.weight_kg) + ' กก.' : '', ...c.boxes, temp].filter(Boolean).join(' · ');
  }
  function board(rows) {
    const groups = ['ทั้งหมด','รอเสนอราคา','เสนอแล้ว','ลูกค้าเลือกแล้ว','ประวัติ'];
    const ended = {CLOSED:'ปิดงานแล้ว',CANCELLED:'ยกเลิกงานแล้ว'};
    const group = r => r.quote === 'chosen' ? (ended[r.job] ? 4 : 3) :
      r.asking && !r.declined_at && (!r.quote || r.quote === 'withdrawn') ? 1 :
      r.quote === 'active' ? 2 : 4;
    const grid = el('div', '', 'grid'), box = el('section'), head = el('div','','line');
    const input = el('input'), filters = el('div','','filters'), list = el('div');
    input.type = 'search';
    input.placeholder = 'สินค้า เลขงาน หรือเส้นทาง';
    input.setAttribute('aria-label','ค้นหางาน');
    head.append(el('h2','คำขอราคาและงานขนส่ง'),input);
    let selected = 0;
    function draw() {
      const q = input.value.trim().toLowerCase();
      list.replaceChildren();
      [...filters.children].forEach((btn,i) => btn.setAttribute('aria-pressed', String(i === selected)));
      for (const r of rows) {
        const k = group(r);
        if ((selected && k !== selected) || ![r.no,r.origin,r.destination,r.lane,cargo(r)].join(' ').toLowerCase().includes(q)) continue;
        const dest = r.quote === 'chosen' ? 'work/' + encodeURIComponent(r.shipment_id) : 'rfq/' + encodeURIComponent(r.rfq_id);
        const a = link('',dest,'row'), info = el('div',r.origin + ' → ' + r.destination);
        const deadline = new Date(r.expires_at).toLocaleString('th-TH',{dateStyle:'short',timeStyle:'short'});
        const goods = cargo(r);
        if (goods) info.append(el('div',goods,'goods'));
        info.append(el('small',[r.no,r.lane,r.ready_on ? 'สินค้าพร้อม '+new Date(r.ready_on.slice(0,10)+'T00:00:00').toLocaleDateString('th-TH',{day:'numeric',month:'short',year:'2-digit'}) : '',r.asking ? 'ปิดรับ '+deadline : 'ปิดรับแล้ว'].filter(Boolean).join(' · ')));
        let tag = groups[k];
        if (k === 2 && r.valid_until && new Date(r.valid_until) < new Date()) tag = 'ราคาหมดอายุ';
        if (k === 3) tag = 'จัดการงานและตู้สินค้า';
        if (k === 4) tag = ended[r.job] || (r.declined_at ? 'ปฏิเสธแล้ว' : r.quote === 'lost' ? 'ไม่ได้รับเลือก' : 'ดูรายละเอียด');
        a.append(info,el('span',tag+' →'));
        list.append(a);
      }
      if (!list.children.length) list.append(el('p',rows.length ? 'ไม่พบงานตามเงื่อนไข' : 'ยังไม่มีคำขอราคาส่งถึงองค์กรของคุณ'));
    }
    groups.forEach((name,i) => {
      const b = el('button',name);
      b.onclick = () => { selected = i; draw(); };
      filters.append(b);
      if (i > 0 && i < 4) {
        const card = el('button',name,'card');
        card.append(el('strong',String(rows.filter(r => group(r) === i).length)));
        card.onclick = () => { input.value = ''; b.click(); box.scrollIntoView({block:'nearest'}); };
        grid.append(card);
      }
    });
    input.oninput = draw;
    box.append(head,filters,list);
    if (rows.length === 200) box.append(el('p','แสดงและนับเฉพาะ 200 รายการที่ระบบส่งกลับ','note'));
    area.append(grid,box);
    draw();
  }
  async function load() {
    actions.replaceChildren();
    area.replaceChildren();
    status.textContent = 'กำลังตรวจสอบสิทธิ์องค์กร…';
    const s = await get('status');
    if (!s.ready || !s.show) {
      status.textContent = 'ยังไม่เปิดบริการสำหรับบัญชีนี้ กรุณาติดต่อส่วนกลาง AgroLink หรือ CEO จังหวัด';
      actions.append(el('a','เปลี่ยนบัญชี','primary'));
      actions.firstChild.href = 'login.html?next=shipping';
      return;
    }
    const f = s.forwarder || s.join_open ? await get('forwarder') : null;
    status.textContent = '';
    const bar = el('div','','line'), refresh = el('button','อัปเดตข้อมูล');
    refresh.onclick = () => location.reload();
    bar.append(el('h2',f?.org_name || session.display_name || 'งานขององค์กร'),refresh);
    area.append(bar);
    if (f) {
      actions.append(link(f.status ? 'ข้อมูลและเอกสารผู้ให้บริการ' : 'สมัครเป็นผู้ให้บริการชิปปิ้ง','forwarder','primary'));
      if (f.working) actions.append(link('คำขอราคาทั้งหมด','rfqs'));
      else {
        const state = {draft:'ร่างใบสมัคร',pending:'รอส่วนกลางตรวจเอกสาร',returned:'กรุณาแก้ไขใบสมัคร',suspended:'พักสิทธิ์รับงาน',approved:'ตรวจสอบอายุเอกสารกับส่วนกลาง'};
        const note = !f.kyb_ok ? 'องค์กรต้องผ่านการตรวจสอบก่อนสมัคร' : state[f.status] || 'กรอกข้อมูลและแนบเอกสารเพื่อสมัครเป็นผู้ให้บริการ';
        area.append(el('p',[note,f.message,!f.join_open && 'ขณะนี้ปิดรับใบสมัคร'].filter(Boolean).join(' · ')));
      }
    }
    if (s.can_ask) actions.append(link('สร้างงานขอราคา','new'));
    if (s.shipments || s.can_ask) actions.append(link('งานที่ว่าจ้าง','shipments'));
    if (s.shipments || f?.working) actions.append(link('งานรถที่เรียก','trucks'));
    if (f?.working) board((await get('rfqs')).rfqs);
  }
  load().catch(err => {
    status.textContent = err.message || 'โหลดข้อมูลงานไม่ได้ กรุณาลองอีกครั้ง ';
    const retry = el('button','ลองอีกครั้ง');
    retry.onclick = () => location.reload();
    status.append(retry);
  });
})();
