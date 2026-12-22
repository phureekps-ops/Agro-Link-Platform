/**
 * ธุรกรรมตัวอย่าง (DEMO) ตาม SDS Part 11 / Final Acceptance — ข้าวหอมมะลิ 5,000 ตัน (db/grant_rice_demo_r7.sql)
 *
 *   ensureOrgs(c)   องค์กรตัวอย่าง 9 ราย (+ AgroLink = ทีมงาน) — ข้อมูลตั้งต้น (master data) ชื่อขึ้นต้น [DEMO]
 *   STEPS           ขั้นของธุรกรรม — ทุกขั้นเรียก API จริงของระบบในนามองค์กรตัวอย่าง (ไม่แก้ฐานข้อมูลตรง)
 *                   ขั้นของทีมงาน (ตั้งข้อตกลงค่าธรรมเนียม · ร่างผลจัดสรร) ใช้ token ของทีมงานที่กดปุ่ม
 *   runStep(ctx)    ทำขั้นถัดไปของ run · คืน { done, wait_until?, log }
 *
 * กติกาจริงของระบบยังใช้ทุกข้อ: ปิดรับข้อเสนอต้องครบเวลา (ขั้นต่ำ 5 นาที) · ผู้ซื้อยืนยันผลจัดสรรเอง · ผู้ขายยืนยันปริมาณ ·
 * ผู้ตรวจภายนอกให้ผลไม่ผ่าน = รับเต็มไม่ได้ · ใบสรุปยอดต้องให้อีกฝ่ายอนุมัติ · ค่าธรรมเนียมของรายการตัวอย่างบันทึกเป็น "ยกเว้น"
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const DEMO_TAG = '[DEMO]';
const ORGS = [
  { key: 'buyer', type: 'Buyer', role: 'Buyer', name: '[DEMO] บริษัท ข้าวไทยส่งออก จำกัด (Thai Rice Export Co., Ltd.)' },
  { key: 'mill_a', type: 'Mill', role: 'Mill', name: '[DEMO] โรงสี A (Rice Mill A)', province: 'ร้อยเอ็ด', stock: 2000, price: 32400, offer: 1800, alloc: 1500, trucks: 10 },
  { key: 'mill_b', type: 'Mill', role: 'Mill', name: '[DEMO] โรงสี B (Rice Mill B)', province: 'สุรินทร์', stock: 1500, price: 32600, offer: 1500, alloc: 1200, trucks: 8 },
  { key: 'mill_c', type: 'Mill', role: 'Mill', name: '[DEMO] โรงสี C (Rice Mill C)', province: 'ยโสธร', stock: 1200, price: 32800, offer: 1200, alloc: 1000, trucks: 7 },
  // สหกรณ์ตัวอย่างใช้ประเภทองค์กรหลัก "Mill" (บทบาทผู้ขาย = สหกรณ์) เพื่อไม่ให้ไปโผล่ในรายชื่อสหกรณ์ของโมดูลอื่น
  { key: 'coop_a', type: 'Mill', role: 'Cooperative', name: '[DEMO] สหกรณ์การเกษตร A (Agricultural Cooperative A)', province: 'ศรีสะเกษ', stock: 900, price: 32500, offer: 900, alloc: 800, trucks: 5 },
  { key: 'coop_b', type: 'Mill', role: 'Cooperative', name: '[DEMO] สหกรณ์การเกษตร B (Agricultural Cooperative B)', province: 'อุบลราชธานี', stock: 600, price: 32700, offer: 600, alloc: 500, trucks: 4 },
  { key: 'inspector', type: 'QualityInspector', role: 'QualityInspector', name: '[DEMO] บริษัทตรวจสอบคุณภาพ (Quality Inspection Company)' },
  { key: 'logistics', type: 'Logistics', role: 'Logistics', name: '[DEMO] บริษัทขนส่ง A (Logistics Company A)' },
  { key: 'finance', type: 'Lender', role: 'Lender', name: '[DEMO] สถาบันการเงิน A (Financial Institution A)' },
];
const SUPPLIERS = ORGS.filter((o) => o.stock);
const TRUCK_TONS = 30;
const REQ_QTY = 5000;
const OFFER_MINUTES = 5;

const bkkDay = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

async function ensureOrgs(c) {
  const out = {};
  for (const o of ORGS) {
    // eslint-disable-next-line no-await-in-loop
    let row = (await c.query(
      `SELECT d.org_id, o.org_name, o.auth_subject_id FROM procurement.demo_organization d JOIN identity.organization o ON o.org_id = d.org_id WHERE d.demo_key = $1`, [o.key],
    )).rows[0];
    if (!row) {
      const login = `oidc|demo-${o.key.replace('_', '-')}-${crypto.randomBytes(5).toString('hex')}`;
      // eslint-disable-next-line no-await-in-loop
      row = (await c.query(
        `INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, auth_subject_id, region_code)
         VALUES ($1, $2, $3, 'Verified', $4, NULL) RETURNING org_id, org_name, auth_subject_id`,
        [o.type, o.name, `DEMO${crypto.randomBytes(6).toString('hex').toUpperCase()}`, login],
      )).rows[0];
      // eslint-disable-next-line no-await-in-loop
      await c.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [row.org_id]);
      // eslint-disable-next-line no-await-in-loop
      await c.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [row.org_id, o.role]);
      // eslint-disable-next-line no-await-in-loop
      await c.query('INSERT INTO procurement.demo_organization (org_id, demo_key) VALUES ($1, $2)', [row.org_id, o.key]);
    }
    out[o.key] = { ...o, org_id: row.org_id, org_name: row.org_name, login_code: row.auth_subject_id };
  }
  return out;
}

async function loadOrgs(c) {
  const rows = (await c.query(
    `SELECT d.demo_key, d.org_id, o.org_name, o.auth_subject_id FROM procurement.demo_organization d JOIN identity.organization o ON o.org_id = d.org_id`,
  )).rows;
  const by = Object.fromEntries(rows.map((r) => [r.demo_key, r]));
  return ORGS.map((o) => (by[o.key] ? { ...o, org_id: by[o.key].org_id, org_name: by[o.key].org_name, login_code: by[o.key].auth_subject_id } : { ...o, org_id: null }));
}

// ---------------------------------------------------------------- ตัวเรียก API ของระบบเอง
class DemoError extends Error { constructor(msg, detail) { super(msg); this.detail = detail; } }
/**
 * done = คำสั่งเขียนที่สำเร็จแล้วของขั้นนี้ (เก็บใน state) — ลองขั้นเดิมซ้ำจะข้ามคำสั่งที่ทำไปแล้ว ไม่สร้างรายการซ้ำ
 * ทุกขั้นเรียก API ตามลำดับเดิมเสมอ จึงจับคู่ด้วย "ครั้งที่เท่าไรของคำสั่งนี้"
 */
const slim = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || ['number', 'boolean'].includes(typeof x) || (typeof x === 'string' && x.length <= 80))) : null);
function apiClient({ base, adminAuth, done = {} }) {
  const seen = {};
  const tok = (orgId) => jwt.sign({ subjectType: 'organization', subjectId: orgId, typ: 'access', demo: true }, process.env.JWT_SECRET, { expiresIn: '15m' });
  async function call(who, method, path, body, { expect } = {}) {
    let key = null;
    if (method !== 'GET') {
      const k = `${method} ${path} ${who}`;
      seen[k] = (seen[k] || 0) + 1;
      key = `${k} #${seen[k]}`;
      if (done[key]) return done[key];
    }
    const auth = who === 'admin' ? adminAuth : `Bearer ${tok(who)}`;
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: auth }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch (e) { json = { raw: txt.slice(0, 300) }; }
    if (expect !== undefined ? res.status !== expect : !res.ok) {
      throw new DemoError(`${method} ${path} → ${res.status} ${(json && json.error) || ''}`.trim(), json);
    }
    if (key) done[key] = slim(json) || {};
    return json;
  }
  return { call };
}

// ---------------------------------------------------------------- ขั้นของธุรกรรม
// แต่ละขั้น: { key, title, tcs, run(ctx) } · ctx = { orgs (by key), st (state ที่เก็บต่อ), call, log(text) }
const id = (ctx, key) => ctx.orgs[key].org_id;
const STEPS = [
  {
    key: 'stock', title: 'ผู้ขาย 5 รายบันทึกสต็อกข้าวหอมมะลิรายล็อต', tcs: [],
    async run(ctx) {
      ctx.st.lots = {};
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const lot = await ctx.call(id(ctx, s.key), 'POST', '/ricetrade/lots', {
          product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70', on_hand: s.stock,
          moisture_percent: 13.8, quality: { broken: 4.5, whole_kernel: 66 }, asking_price: s.price, warehouse_name: `${s.name.replace(DEMO_TAG, '').trim()} — คลังหลัก`,
          warehouse_address: `เลขที่ ${10 + SUPPLIERS.indexOf(s)} หมู่ 3 อ.เมือง`, province: s.province,
        }, { expect: 201 });
        ctx.st.lots[s.key] = lot.lot_id;
        ctx.log(`${s.name}: ล็อต ${lot.lot_no} ข้าวสารหอมมะลิ ${fmt(s.stock)} ตัน (จ.${s.province})`);
      }
    },
  },
  {
    key: 'requirement', title: 'ผู้ซื้อประกาศความต้องการข้าวหอมมะลิ 5,000 ตัน · AgroLink จับคู่ผู้ขายที่สต็อกตรงสเปก', tcs: ['TC-001', 'TC-002'],
    async run(ctx) {
      const b = id(ctx, 'buyer');
      const pts = await ctx.call(b, 'GET', '/ricetrade/receiving-points');
      let pt = pts.find((p) => p.active !== false);
      if (!pt) {
        pt = await ctx.call(b, 'POST', '/ricetrade/receiving-points', {
          name: '[DEMO] คลังส่งออก แหลมฉบัง', address: '88 ถ.สุขุมวิท ต.ทุ่งสุขลา อ.ศรีราชา', province: 'ชลบุรี', contact_name: 'ฝ่ายคลังสินค้า',
          contact_phone: '0380000000', max_vehicle: 'trailer', has_weighbridge: true,
        }, { expect: 201 });
      }
      // AgroLink จับคู่: ล็อตข้าวสารหอมมะลิที่ผ่าน/ยังไม่ตัดสินคุณภาพ และมีสต็อกขายได้ ของผู้ขายตัวอย่าง
      const matched = [];
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const lots = await ctx.call(id(ctx, s.key), 'GET', '/ricetrade/lots');
        // นับเฉพาะล็อตของธุรกรรมนี้ (ล็อตจากธุรกรรมตัวอย่างครั้งก่อนไม่นำมารวม ให้ตัวเลขตรงกับฉากตัวอย่าง)
        const free = lots.filter((l) => l.lot_id === ctx.st.lots[s.key] && l.status === 'active' && l.product_form === 'milled' && l.rice_type === 'hom_mali' && l.quality_status !== 'failed')
          .reduce((t, l) => t + Number(l.free_stock), 0);
        if (free > 0) matched.push({ key: s.key, free });
      }
      const total = matched.reduce((t, m) => t + m.free, 0);
      ctx.log(`AgroLink พบผู้ขาย ${matched.length} รายที่มีข้าวสารหอมมะลิตรงสเปก รวมขายได้ ${fmt(total)} ตัน (ต้องการ ${fmt(REQ_QTY)} ตัน)`);
      const rq = await ctx.call(b, 'POST', '/ricetrade/requirements', {
        buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
        product_description: '[DEMO] ข้าวหอมมะลิไทย 100% ชั้น 1 เพื่อการส่งออก', quantity: REQ_QTY, delivery_from: bkkDay(0), delivery_to: bkkDay(30),
        supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: OFFER_MINUTES, mill_confirm_hours: 24,
        receiving_point_id: pt.point_id, packaging: 'กระสอบ PP 50 กก. ตราผู้ส่งออก', payment_terms: 'ชำระภายใน 7 วันหลังอนุมัติใบสรุปยอด',
        procurement_method: 'invited', invited_org_ids: matched.map((m) => id(ctx, m.key)), weight_tolerance_percent: 0.5,
        notes: 'ธุรกรรมตัวอย่าง (DEMO) — ไม่ใช่การซื้อขายจริง',
      }, { expect: 201 });
      ctx.st.round_id = rq.round_id;
      ctx.st.round_no = rq.round_no;
      ctx.log(`ความต้องการ ${rq.round_no} (เลขที่ไม่ซ้ำ) · ราคาเจรจาได้ · ส่งมอบภายใน 30 วัน · เชิญผู้ขายที่จับคู่ได้ ${matched.length} ราย · เปิดรับข้อเสนอ ${OFFER_MINUTES} นาที`);
    },
  },
  {
    key: 'quotations', title: 'ผู้ขาย 5 รายเสนอราคาจากล็อตของตน', tcs: ['TC-002'],
    async run(ctx) {
      ctx.st.offers = {};
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const o = await ctx.call(id(ctx, s.key), 'PUT', `/ricetrade/rounds/${ctx.st.round_id}/offer`, {
          price_basis: 'delivered', unit_price: s.price, max_qty: s.offer, origin_address: `${s.name.replace(DEMO_TAG, '').trim()} อ.เมือง`,
          origin_province: s.province, lot_id: ctx.st.lots[s.key], note: 'ราคาส่งถึงคลังส่งออก แหลมฉบัง',
        });
        ctx.st.offers[s.key] = o.offer_id;
        ctx.log(`${s.name}: เสนอ ${fmt(s.offer)} ตัน × ${fmt(s.price)} บาท/ตัน (ส่งถึง)`);
      }
    },
  },
  {
    key: 'close', title: 'ปิดรับข้อเสนอเมื่อครบเวลา → ระบบคำนวณผลจัดสรรเบื้องต้น', tcs: ['TC-003'],
    async run(ctx) {
      const r = await ctx.call(id(ctx, 'buyer'), 'GET', `/ricetrade/rounds/${ctx.st.round_id}`);
      if (r.status === 'open') return { wait_until: r.closes_at };
      const sum = (r.allocations || []).reduce((t, a) => t + Number(a.quantity), 0);
      ctx.log(`ปิดรับแล้ว — ข้อเสนอ ${r.offers.length} ราย · ระบบเสนอผลจัดสรรตามคะแนนจับคู่ รวม ${fmt(sum)} ตัน (ไม่เกินสต็อกที่ขายได้ของแต่ละราย)`);
      return null;
    },
  },
  {
    key: 'negotiation', title: 'ผู้ซื้อต่อรองราคาและปริมาณกับโรงสี A (มีประวัติครบ)', tcs: ['TC-006'],
    async run(ctx) {
      const b = id(ctx, 'buyer'); const a = id(ctx, 'mill_a');
      const p = await ctx.call(b, 'POST', `/ricetrade/offers/${ctx.st.offers.mill_a}/negotiation`, {
        kind: 'proposal', message: 'ขอราคา 32,200 บาท/ตัน สำหรับ 1,500 ตัน', changes: { unit_price: 32200, quantity: 1500 },
      }, { expect: 201 });
      ctx.log('ผู้ซื้อเสนอ: 32,200 บาท/ตัน · 1,500 ตัน (เดิม 32,400 · 1,800 ตัน)');
      const ct = await ctx.call(a, 'POST', `/ricetrade/negotiation/${p.entry_id}/respond`, {
        action: 'counter', note: 'ต้นทุนสีและขนส่งสูงขึ้น', changes: { unit_price: 32300, quantity: 1500 },
      });
      ctx.log('โรงสี A โต้กลับ: 32,300 บาท/ตัน · 1,500 ตัน');
      await ctx.call(b, 'POST', `/ricetrade/negotiation/${ct.counter_entry_id}/respond`, { action: 'accept', note: 'ตกลง' });
      ctx.log('ผู้ซื้อยอมรับ — ราคาโรงสี A เป็น 32,300 บาท/ตัน (บันทึกค่าเดิม/ค่าใหม่ ผู้บันทึก และเวลาทุกครั้ง)');
    },
  },
  {
    key: 'allocation', title: 'เจ้าหน้าที่จัดซื้อ AgroLink ร่างผลจัดสรร 5 ราย → ผู้ซื้อใช้ร่างและยืนยันเอง', tcs: ['TC-003'],
    async run(ctx) {
      const lines = SUPPLIERS.map((s) => ({ offer_id: ctx.st.offers[s.key], quantity: s.alloc }));
      const rec = await ctx.call('admin', 'POST', `/admin/procurement-desk/rounds/${ctx.st.round_id}/recommendation`, {
        lines, note: '[DEMO] กระจาย 5 แหล่งตามสต็อกที่ขายได้ · โรงสี A ตามราคาที่ต่อรองแล้ว',
      }, { expect: 201 });
      ctx.log(`เจ้าหน้าที่จัดซื้อร่างผลจัดสรร: ${SUPPLIERS.map((s) => `${s.name.replace(DEMO_TAG, '').split(' (')[0].trim()} ${fmt(s.alloc)}`).join(' · ')} = ${fmt(rec.total)} ตัน`);
      const b = id(ctx, 'buyer');
      await ctx.call(b, 'POST', `/ricetrade/rounds/${ctx.st.round_id}/recommendation/${rec.rec_id}/apply`, { note: 'ใช้ร่างของเจ้าหน้าที่' });
      await ctx.call(b, 'POST', `/ricetrade/rounds/${ctx.st.round_id}/allocation/confirm`);
      ctx.log('ผู้ซื้อใช้ร่างและกดยืนยันผลจัดสรรเอง → ส่งให้ผู้ขายยืนยันปริมาณ');
    },
  },
  {
    key: 'po', title: 'ผู้ขายยืนยันปริมาณ → จองสต็อก · ใบสั่งซื้อหลัก 1 ใบ + ใบสั่งซื้อรายผู้ขาย 5 ใบ', tcs: ['TC-005', 'TC-007'],
    async run(ctx) {
      ctx.st.allocations = {};
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const a = (await ctx.call(id(ctx, s.key), 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === ctx.st.round_id);
        if (!a) throw new DemoError(`allocation_not_found (${s.name})`);
        // eslint-disable-next-line no-await-in-loop
        if (a.state !== 'accepted') await ctx.call(id(ctx, s.key), 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
        ctx.st.allocations[s.key] = a.allocation_id;
      }
      const m = (await ctx.call(id(ctx, 'buyer'), 'GET', '/ricetrade/master-pos')).find((x) => x.round_id === ctx.st.round_id);
      if (!m) throw new DemoError('master_po_not_issued');
      ctx.st.master_id = m.master_id;
      ctx.st.master_no = m.master_no;
      const mine = {};
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const a = (await ctx.call(id(ctx, s.key), 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === ctx.st.round_id);
        mine[s.key] = a;
      }
      ctx.log(`ใบสั่งซื้อหลัก ${m.master_no} · ${SUPPLIERS.map((s) => `${mine[s.key].po_number} (${fmt(mine[s.key].quantity)} ตัน · จองสต็อก ${fmt(mine[s.key].lot_reserved)})`).join(' · ')}`);
    },
  },
  {
    key: 'inspection', title: 'ผู้ตรวจคุณภาพภายนอกตรวจล็อตของโรงสี A ก่อนส่ง', tcs: ['TC-008'],
    async run(ctx) {
      const b = id(ctx, 'buyer'); const i = id(ctx, 'inspector');
      const q = await ctx.call(b, 'POST', '/ricetrade/inspection-requests', {
        inspector_org_id: i, lot_id: ctx.st.lots.mill_a, scope: 'สุ่มตัวอย่างตรวจความชื้น ข้าวหัก ต้นข้าว ความบริสุทธิ์ ก่อนส่งมอบ', inspection_location: 'คลังหลักโรงสี A',
      }, { expect: 201 });
      await ctx.call(i, 'POST', `/ricetrade/inspection-requests/${q.request_id}/respond`, { accept: true });
      await ctx.call(i, 'POST', `/ricetrade/inspection-requests/${q.request_id}/result`, {
        result: 'PASS', measurements: { moisture: 13.6, broken: 4.2, whole_kernel: 68, purity: 92.5 }, equipment: 'Kett PM-450 · ตะแกรงคัดข้าวหัก',
        calibration: 'สอบเทียบ 1 พ.ย. 2569 · ใบรับรอง CAL-DEMO-001', sample_ref: `${q.request_no}-S1`, sample_qty: '2 กก.', inspector_name: '[DEMO] นายตรวจ ละเอียด',
        inspected_at: new Date().toISOString(), note: 'ผ่านตามข้อกำหนด',
      });
      ctx.log(`${q.request_no}: ผู้ตรวจภายนอกรับงานและให้ผล PASS (ความชื้น 13.6% · ข้าวหัก 4.2% · ต้นข้าว 68%) → Quality Passport ของล็อต`);
    },
  },
  {
    key: 'shipments', title: 'ส่งมอบรอบแรกหลายเที่ยวต่อใบสั่งซื้อ · ใบชั่งต้นทาง (น้ำหนักรวม − รถเปล่า = สุทธิ)', tcs: ['TC-009', 'TC-010'],
    async run(ctx) {
      ctx.st.deliveries = {};
      let n = 0; let tons = 0;
      for (const s of SUPPLIERS) {
        ctx.st.deliveries[s.key] = [];
        for (let t = 1; t <= s.trucks; t += 1) {
          n += 1;
          const plate = `${70 + SUPPLIERS.indexOf(s)}-${String(1000 + t).slice(1)} DEMO`;
          // eslint-disable-next-line no-await-in-loop
          const d = await ctx.call(id(ctx, s.key), 'POST', `/ricetrade/allocations/${ctx.st.allocations[s.key]}/deliveries`, {
            delivered_on: bkkDay(0), quantity: TRUCK_TONS, vehicle_plate: plate, ticket_ref: `WB-${s.key.toUpperCase()}-${t}`,
          }, { expect: 201 });
          const gross = 45000 + ((n * 37) % 400); const tare = 15000 + ((n * 13) % 120);
          // eslint-disable-next-line no-await-in-loop
          await ctx.call(id(ctx, s.key), 'POST', `/ricetrade/deliveries/${d.delivery_id}/tickets`, {
            side: 'origin', ticket_no: `O-${s.key.toUpperCase()}-${t}`, weighbridge: 'เครื่องชั่งรถโรงสี', gross_kg: gross, tare_kg: tare, data_source: 'manual',
          }, { expect: 201 });
          ctx.st.deliveries[s.key].push({ id: d.delivery_id, gross, tare });
          tons += TRUCK_TONS;
        }
      }
      ctx.log(`${n} เที่ยว รวม ${fmt(tons)} ตัน (รถละ ${TRUCK_TONS} ตัน) · ตัวอย่างใบชั่ง: รวม ${fmt(ctx.st.deliveries.mill_a[0].gross)} − รถเปล่า ${fmt(ctx.st.deliveries.mill_a[0].tare)} = สุทธิ ${fmt(ctx.st.deliveries.mill_a[0].gross - ctx.st.deliveries.mill_a[0].tare)} กก.`);
      ctx.log('ใบสั่งซื้อแต่ละใบรับหลายเที่ยว · ส่วนที่เหลือส่งรอบถัดไปภายในช่วงส่งมอบ');
    },
  },
  {
    key: 'receiving', title: 'ผู้ซื้อชั่งปลายทางและตัดสินการรับ · ผู้ตรวจไม่ผ่าน = รับเต็มไม่ได้ · รับ/ปฏิเสธแยกกัน', tcs: ['TC-008', 'TC-010', 'TC-011'],
    async run(ctx) {
      const b = id(ctx, 'buyer'); const i = id(ctx, 'inspector');
      let ok = 0; let cond = 0; let rej = 0;
      for (const s of SUPPLIERS) {
        const list = ctx.st.deliveries[s.key];
        for (let k = 0; k < list.length; k += 1) {
          const d = list[k];
          const destNet = d.gross - d.tare - (20 + ((k * 11) % 40));
          // eslint-disable-next-line no-await-in-loop
          await ctx.call(b, 'POST', `/ricetrade/deliveries/${d.id}/tickets`, {
            side: 'destination', ticket_no: `D-${s.key.toUpperCase()}-${k + 1}`, weighbridge: 'เครื่องชั่งคลังแหลมฉบัง', gross_kg: destNet + 15000, tare_kg: 15000, data_source: 'manual',
          }, { expect: 201 });
          const last = k === list.length - 1;
          if (s.key === 'coop_b' && last) {
            // เที่ยวสุดท้ายของสหกรณ์ B: ผู้ตรวจภายนอกตรวจปลายทาง → ไม่ผ่าน → ระบบไม่ให้รับเต็ม → ผู้ซื้อปฏิเสธ
            // eslint-disable-next-line no-await-in-loop
            const q = await ctx.call(b, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: i, delivery_id: d.id, scope: 'ตรวจปลายทางก่อนรับ (สุ่มตามแผน)' }, { expect: 201 });
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(i, 'POST', `/ricetrade/inspection-requests/${q.request_id}/respond`, { accept: true });
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(i, 'POST', `/ricetrade/inspection-requests/${q.request_id}/result`, {
              result: 'FAIL', measurements: { moisture: 15.9, broken: 7.8 }, equipment: 'Kett PM-450', calibration: 'สอบเทียบ 1 พ.ย. 2569 · CAL-DEMO-001',
              sample_ref: `${q.request_no}-S1`, inspector_name: '[DEMO] นายตรวจ ละเอียด', inspected_at: new Date().toISOString(), note: 'ความชื้นและข้าวหักเกินเกณฑ์',
            });
            // eslint-disable-next-line no-await-in-loop
            const blocked = await ctx.call(b, 'POST', `/ricetrade/deliveries/${d.id}/decision`, { decision: 'accept', received_by: '[DEMO] ฝ่ายคลัง' }, { expect: 409 });
            ctx.log(`${q.request_no}: ผู้ตรวจภายนอกให้ผล FAIL กับเที่ยวสุดท้ายของสหกรณ์ B → ระบบไม่ให้รับเต็ม (${blocked.error})`);
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(b, 'POST', `/ricetrade/deliveries/${d.id}/decision`, { decision: 'reject', note: 'ผู้ตรวจภายนอกให้ผลไม่ผ่าน: ความชื้น 15.9% ข้าวหัก 7.8%' });
            rej += TRUCK_TONS;
          } else if (s.key === 'mill_c' && last) {
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(b, 'POST', `/ricetrade/deliveries/${d.id}/decision`, { decision: 'conditional', deduction_percent: 1.5, note: 'ข้าวหักเกินเล็กน้อย', received_by: '[DEMO] ฝ่ายคลัง' });
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(id(ctx, 'mill_c'), 'POST', `/ricetrade/deliveries/${d.id}/conditional-response`, { accept: true });
            cond += TRUCK_TONS;
          } else {
            // eslint-disable-next-line no-await-in-loop
            await ctx.call(b, 'POST', `/ricetrade/deliveries/${d.id}/decision`, { decision: 'accept', received_by: '[DEMO] ฝ่ายคลัง' });
            ok += TRUCK_TONS;
          }
        }
      }
      ctx.log(`ใบชั่งปลายทางทุกเที่ยว (ต่างจากต้นทาง ≤ 0.2% อยู่ในเกณฑ์ 0.5%) · รับเต็ม ${fmt(ok)} ตัน · รับแบบหักราคา 1.5% ${fmt(cond)} ตัน (โรงสี C ยอมรับ) · ปฏิเสธ ${fmt(rej)} ตัน (สหกรณ์ B)`);
    },
  },
  {
    key: 'settlement', title: 'ผู้ขายจัดทำใบสรุปยอดจากปริมาณที่รับจริง → ผู้ซื้ออนุมัติ → ค่าธรรมเนียม AgroLink ตามข้อตกลง', tcs: ['TC-012', 'TC-013'],
    async run(ctx) {
      const b = id(ctx, 'buyer');
      ctx.st.settlements = {};
      let fees = 0;
      for (const s of SUPPLIERS) {
        // eslint-disable-next-line no-await-in-loop
        const st = await ctx.call(id(ctx, s.key), 'POST', '/ricetrade/settlements', { allocation_id: ctx.st.allocations[s.key], vat_percent: 0, wht_percent: 1 }, { expect: 201 });
        // eslint-disable-next-line no-await-in-loop
        await ctx.call(id(ctx, s.key), 'POST', `/ricetrade/settlements/${st.settlement_id}/submit`);
        // eslint-disable-next-line no-await-in-loop
        await ctx.call(b, 'POST', `/ricetrade/settlements/${st.settlement_id}/decision`, { action: 'approve', note: 'ตรวจแล้วถูกต้อง' });
        // eslint-disable-next-line no-await-in-loop
        const v = await ctx.call(b, 'GET', `/ricetrade/settlements/${st.settlement_id}`);
        const fee = (v.fees || []).reduce((t, f) => t + Number(f.fee_amount || 0), 0);
        fees += fee;
        ctx.st.settlements[s.key] = st.settlement_id;
        ctx.log(`${v.settlement_no} ${s.name.replace(DEMO_TAG, '').split(' (')[0].trim()}: รับ ${fmt(v.accepted_qty)} ตัน × ${fmt(v.unit_price)} − หักคุณภาพ ${fmt(Math.abs(v.quality_adjustment))} − หัก ณ ที่จ่าย 1% = สุทธิ ${fmt(v.net_payable)} บาท`);
      }
      ctx.log(`ค่าธรรมเนียม AgroLink ตามข้อตกลงที่ตั้งไว้ (ผู้ซื้อจ่าย 0.25% ของมูลค่าที่รับจริง) รวม ${fmt(fees)} บาท — รายการตัวอย่างบันทึกเป็น "ยกเว้น" ไม่เรียกเก็บจริง`);
    },
  },
  {
    key: 'payment', title: 'ผู้ซื้อบันทึกการโอน → ผู้ขายยืนยันรับเงิน = ปิดยอด (สหกรณ์ B ค้างไว้ให้เห็นยอดค้างชำระ)', tcs: ['TC-012', 'TC-016'],
    async run(ctx) {
      const b = id(ctx, 'buyer');
      for (const s of SUPPLIERS) {
        if (s.key === 'coop_b') continue;
        const sid = ctx.st.settlements[s.key];
        // eslint-disable-next-line no-await-in-loop
        const v = await ctx.call(b, 'GET', `/ricetrade/settlements/${sid}`);
        // eslint-disable-next-line no-await-in-loop
        await ctx.call(b, 'POST', `/ricetrade/settlements/${sid}/payment`, { paid_on: bkkDay(0), ref: `DEMO-TRF-${s.key.toUpperCase()}`, amount: Number(v.outstanding) });
        // eslint-disable-next-line no-await-in-loop
        await ctx.call(id(ctx, s.key), 'POST', `/ricetrade/settlements/${sid}/acknowledge`, { received: true });
      }
      ctx.log('ปิดยอด 4 ใบ · สหกรณ์ B อนุมัติแล้วรอผู้ซื้อโอน (แสดงเป็นยอดค้างใน KPI) · ดูภาพรวมทั้งธุรกรรมได้ที่รายงาน & KPI (กรองผู้ซื้อ [DEMO])');
    },
  },
];

// ---------------------------------------------------------------- ตรวจฐานข้อมูลก่อนเริ่ม
// [ไฟล์ที่ต้องรัน, สิ่งที่ขาด, เงื่อนไข SQL ที่ต้องเป็นจริง]
const has = (t) => `to_regclass('${t}') IS NOT NULL`;
const PREREQS = [
  ['grant_rice_negotiation_n1.sql', 'ประวัติต่อรอง', has('procurement.offer_negotiation')],
  ['grant_rice_master_po_r2.sql', 'ใบสั่งซื้อหลัก', has('procurement.master_po')],
  ['grant_rice_settlement_r3.sql', 'ใบสรุปยอดชำระ', has('procurement.settlement_statement')],
  ['grant_rice_roles_r4.sql', 'ผู้ตรวจคุณภาพภายนอก', has('procurement.inspection_request')],
  // ฟังก์ชันออกสัญญา/ใบสั่งซื้อทำงานในสิทธิ์เจ้าของฟังก์ชัน — ต้องเขียนตารางสัญญาได้
  ['fix_contract_rls_owner.sql', 'สิทธิ์ออกสัญญา/ใบสั่งซื้อ', `EXISTS (SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner, pg_class c
      WHERE p.oid = to_regprocedure('procurement.issue_sourcing_documents(uuid)') AND c.oid = to_regclass('contract.contract')
        AND (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity OR (c.relowner = p.proowner AND NOT c.relforcerowsecurity)))`],
];
async function missingSql(client) {
  const r = (await client.query(`SELECT ${PREREQS.map((p, i) => `(${p[2]}) AS c${i}`).join(', ')}`)).rows[0];
  return PREREQS.filter((p, i) => !r[`c${i}`]).map(([file, what]) => ({ file, what }));
}

module.exports = { missingSql, ORGS, SUPPLIERS, STEPS, DEMO_TAG, ensureOrgs, loadOrgs, apiClient, DemoError, bkkDay, REQ_QTY };
