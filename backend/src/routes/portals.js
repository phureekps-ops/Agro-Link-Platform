/**
 * GET /auth/my-portals — which portals the logged-in account can open, so
 * frontend/login.html can offer ONE login box and send each user straight to
 * their own portal(s) instead of showing every portal on the platform.
 *
 * This is navigation only. Every portal still enforces its own access rules
 * in its own route file (requireXOrg / resolveEffectiveOrgSubject /
 * requireGovernmentOfficer); listing a portal here grants nothing.
 *
 * Every portal's own api.js stores the same /auth/login response under its
 * own localStorage key, so `storage_key` tells login.html where to put the
 * session for each portal it offers.
 */
const express = require('express');

const { withSessionContext, withServiceRole } = require('../db/pool');
const { requireAuth, STAFF_ROLE_TO_BUSINESS_ROLES } = require('../middleware/auth');
const { carrierModes } = require('../lib/memberCatalog');

const PORTALS = {
  farmer: { name_th: 'เกษตรกร', desc_th: 'ข้อมูลแปลง คะแนนสินเชื่อ สัญญา และคำขอสินเชื่อ', icon: '🌾', url: 'dashboard.html', storage_key: 'agrolink_farmer_session' },
  coop: { name_th: 'สหกรณ์การเกษตร', desc_th: 'บริการสมาชิกสหกรณ์แบบครบวงจร', icon: '🤝', url: 'coop/dashboard.html', storage_key: 'agrolink_coop_session' },
  dairy: { name_th: 'สหกรณ์โคนม', desc_th: 'รับน้ำนม คุณภาพและราคา ฝูงโค ส่งโรงงาน รอบจ่ายสมาชิก', icon: '🐄', url: 'coop/dairy.html', storage_key: 'agrolink_coop_session' },
  feedmill: { name_th: 'โรงงานอาหารสัตว์', desc_th: 'แผนวัตถุดิบ จัดซื้อ ตรวจรับ และขนส่ง', icon: '🌽', url: 'ricetrade/feed-mill.html', storage_key: 'agrolink_ricetrade_session' },
  starchmill: { name_th: 'โรงงานแป้งมัน', desc_th: 'รับซื้อมันสำปะหลังสด ขายแป้งมันและกากมัน', icon: '🌿', url: 'ricetrade/starch-mill.html', storage_key: 'agrolink_ricetrade_session' },
  palmmill: { name_th: 'โรงงานสกัดน้ำมันปาล์ม', desc_th: 'รับซื้อปาล์มสด ขายน้ำมันปาล์มและกากปาล์ม', icon: '🌴', url: 'ricetrade/palm-mill.html', storage_key: 'agrolink_ricetrade_session' },
  produceplant: { name_th: 'โรงงานแปรรูปผักผลไม้', desc_th: 'รับซื้อผักและผลไม้สด ขายสินค้ากระป๋อง แช่แข็ง หมักดอง และอบแห้ง', icon: '🍍', url: 'ricetrade/produce-plant.html', storage_key: 'agrolink_ricetrade_session' },
  mill: { name_th: 'โรงสีข้าว', desc_th: 'รับซื้อข้าวเปลือก สีข้าว จัดการสต๊อก และขายข้าวสาร', icon: '🏭', url: 'ricetrade/mill.html', storage_key: 'agrolink_ricetrade_session' },
  buyer: { name_th: 'ลานรับซื้อพืชผล', desc_th: 'รับซื้อผลผลิตจากเกษตรกร และขายต่อให้โรงงาน โรงสี ผู้ส่งออก', icon: '📦', url: 'buyer/dashboard.html', storage_key: 'agrolink_buyer_session' },
  lender: { name_th: 'ผู้ปล่อยกู้', desc_th: 'พิจารณาและติดตามสินเชื่อ', icon: '🏦', url: 'lender/dashboard.html', storage_key: 'agrolink_lender_session' },
  villagefund: { name_th: 'กองทุนหมู่บ้าน', desc_th: 'บริหารเงินกู้กองทุนหมู่บ้าน', icon: '💰', url: 'villagefund/dashboard.html', storage_key: 'agrolink_villagefund_session' },
  machinery: { name_th: 'เครื่องจักรกล', desc_th: 'รถไถ โดรน รถเกี่ยว และรถบรรทุก', icon: '🚜', url: 'machinery/dashboard.html', storage_key: 'agrolink_machinery_session' },
  rail: { name_th: 'ผู้ให้บริการรถไฟ', desc_th: 'ตารางเดินรถ ค่าระวาง และการจอง', icon: '🚆', url: 'rail.html', storage_key: 'agrolink_carrier_session' },
  ocean: { name_th: 'สายการเดินเรือ', desc_th: 'ตารางเดินเรือ ค่าระวาง และการจอง', icon: '🚢', url: 'ocean.html', storage_key: 'agrolink_carrier_session' },
  air: { name_th: 'สายการบิน', desc_th: 'ตารางเที่ยวบินขนส่งสินค้า ค่าระวาง และการจอง', icon: '✈️', url: 'air.html', storage_key: 'agrolink_carrier_session' },
  shipping: { name_th: 'ชิปปิ้ง/บริการนำเข้าส่งออก', desc_th: 'รับคำขอราคา เสนอค่าขนส่ง จองระวาง และติดตามตู้สินค้า', icon: '🚢', url: 'shipping.html', storage_key: 'agrolink_shipping_session' },
  independent: { name_th: 'ผู้ให้บริการขนส่งอิสระ', desc_th: 'สมัครและติดตามงานรับส่งสินค้าด้วยรถของคุณ', icon: '🛵', url: 'independent-driver.html', storage_key: 'agrolink_logistics_session' },
  logistics: { name_th: 'ผู้ให้บริการขนส่งทางบก', desc_th: 'ขนส่งผลผลิต ปุ๋ย และชีวมวล', icon: '🚚', url: 'logistics/dashboard.html', storage_key: 'agrolink_logistics_session' },
  dryingyard: { name_th: 'ลานตาก/โกดังและไซโล', desc_th: 'บริการลานตากและเก็บผลผลิต', icon: '🌞', url: 'dryingyard/dashboard.html', storage_key: 'agrolink_dryingyard_session' },
  merchant: { name_th: 'ร้านค้าส่งและค้าปลีก', desc_th: 'ขายสินค้าและอาหารสด จัดการสต๊อก และซื้อสินค้าเข้าร้าน', icon: '🏪', url: 'inputsupplier/merchant.html', storage_key: 'agrolink_inputsupplier_session' },
  inputsupplier: { name_th: 'ผู้จำหน่ายปัจจัยการผลิต', desc_th: 'เมล็ดพันธุ์ ปุ๋ย ยา ประกาศราคา และประมูลขายให้สหกรณ์', icon: '🌱', url: 'inputsupplier/dashboard.html', storage_key: 'agrolink_inputsupplier_session' },
  marketvenue: { name_th: 'ตลาดค้าส่งพืชผัก', desc_th: 'พื้นที่ซื้อขายและกระจายสินค้า', icon: '🏪', url: 'marketvenue/dashboard.html', storage_key: 'agrolink_marketvenue_session' },
  fertilizermixing: { name_th: 'ผสมปุ๋ยสั่งตัด', desc_th: 'บริการผสมปุ๋ยตามค่าวิเคราะห์ดิน', icon: '🧪', url: 'fertilizermixing/dashboard.html', storage_key: 'agrolink_fertilizermixing_session' },
  farmeraidfund: { name_th: 'กองทุนสงเคราะห์เกษตรกร', desc_th: 'สินเชื่อ เครื่องจักรกล ปัจจัยการผลิต รับซื้อผลผลิต', icon: '🤲', url: 'farmeraidfund/dashboard.html', storage_key: 'agrolink_farmeraidfund_session' },
  communityenterprise: { name_th: 'วิสาหกิจชุมชนด้านการเกษตร', desc_th: 'สินเชื่อ เครื่องจักรกล ปัจจัยการผลิต รับซื้อผลผลิต', icon: '🏘️', url: 'communityenterprise/dashboard.html', storage_key: 'agrolink_communityenterprise_session' },
  biomassproducer: { name_th: 'ผู้ผลิตสินค้าจากชีวมวล', desc_th: 'ฟางอัดก้อน/อัดเม็ด ยอดอ้อยอัดก้อน ไบโอชาร์', icon: '♻️', url: 'biomassproducer/dashboard.html', storage_key: 'agrolink_biomassproducer_session' },
  savingscoop: { name_th: 'สหกรณ์ออมทรัพย์ / เครดิตยูเนี่ยน', desc_th: 'ตลาดสินเชื่อระหว่างสหกรณ์ — ยื่นข้อเสนอให้กู้ จ่ายตรงถึงผู้ขายตามหลักฐาน', icon: '🏦', url: 'savingscoop/dashboard.html', storage_key: 'agrolink_savingscoop_session' },
  biomassbuyer: { name_th: 'ผู้รับซื้อชีวมวล', desc_th: 'ระบุชนิดชีวมวลและสเปคที่ต้องการ', icon: '🏭', url: 'biomassbuyer/dashboard.html', storage_key: 'agrolink_biomassbuyer_session' },
  dairypartner: { name_th: 'คู่ค้าโคนม', desc_th: 'โรงงานแปรรูปนม ตลาดนมส่วนเกิน ผู้ขายอาหารสัตว์ สัตวแพทย์', icon: '🥛', url: 'dairy-partner.html', storage_key: 'agrolink_dairy_partner_session' },
  agent: { name_th: 'CEO จังหวัด AgroLink', desc_th: 'บริหารเครือข่ายธุรกิจในจังหวัด ลิงก์ชวนสมัคร และหน้าเว็บจังหวัด', icon: '🗺️', url: 'agent/dashboard.html', storage_key: 'agrolink_agent_session' },
  gov: { name_th: 'เจ้าหน้าที่ภาครัฐ', desc_th: 'ติดตามข้อมูลระดับพื้นที่และนโยบาย', icon: '🏛️', url: 'gov/dashboard.html', storage_key: 'agrolink_gov_session' },
  insurance: { name_th: 'บริษัทประกันภัย', desc_th: 'แบบประกัน ใบสมัคร กรมธรรม์ และเคลม จากเกษตรกรและสหกรณ์', icon: '🛡️', url: 'insurance/dashboard.html', storage_key: 'agrolink_insurance_session' },
  rental: { name_th: 'ผู้ให้บริการรถเช่า', desc_th: 'รถว่าง ราคา การจอง ส่งมอบรถ และเงินประกัน', icon: '🚗', url: 'rental/dashboard.html', storage_key: 'agrolink_booking_session' },
  booking: { name_th: 'ผู้ให้บริการที่พัก', desc_th: 'ห้องว่าง ราคารายคืน การจอง เช็กอินและเช็กเอาต์', icon: '🏨', url: 'booking/dashboard.html', storage_key: 'agrolink_booking_session' },
  oae: { name_th: 'สำนักงานเศรษฐกิจการเกษตร (สศก.)', desc_th: 'ข้อมูลเศรษฐกิจการเกษตรและราคาสินค้า', icon: '📊', url: 'oae/dashboard.html', storage_key: 'agrolink_oae_session' },
};

// business role (identity.organization_role.role_type, or org_type for the
// portals that check org_type) → portal keys
const ROLE_PORTALS = {
  Cooperative: ['coop', 'dairy'],
  Buyer: ['buyer'],
  Mill: ['mill'],
  Lender: ['lender'],
  VillageFund: ['villagefund'],
  MachineryService: ['machinery'], TractorService: ['machinery'], DroneService: ['machinery'], HarvesterService: ['machinery'], TruckService: ['machinery'],
  DryingYardService: ['dryingyard'],
  Logistics: ['logistics'],
  InputSupplier: ['inputsupplier', 'merchant'], // สองพอร์ทัล บทบาทเดียวกัน
  MarketVenue: ['marketvenue'],
  FertilizerMixingService: ['fertilizermixing'],
  FarmerAidFund: ['farmeraidfund'],
  AgriCommunityEnterprise: ['communityenterprise'],
  BiomassProducer: ['biomassproducer'],
  BiomassBuyer: ['biomassbuyer'],
  SavingsCooperative: ['savingscoop'],
  CreditUnion: ['savingscoop'],
  ProvincialAgent: ['agent'],
  // ผู้จำหน่ายอาหารสด — อาหารทะเล เนื้อสัตว์ (ไก่ หมู) ผักผลไม้: พอร์ทัลร้านค้า (ได้บทบาท InputSupplier พร้อม KYB · grant_food_supplier_portal.sql)
  SeafoodSupplier: ['merchant'], MeatSupplier: ['merchant'], ProduceSupplier: ['merchant'],
  BookingProvider: ['booking', 'rental'], // ที่พัก (mk8) และรถเช่า (mk9) — แสดงเฉพาะที่ใช้ ดู bookingPortals
  InsuranceCompany: ['insurance'], // พอร์ทัลบริษัทประกันภัย (grant_insurance_i1.sql)
};
/** ประเภทองค์กรที่ยังไม่มีพอร์ทัลเฉพาะ — หน้าเข้าสู่ระบบแสดงข้อความที่ถูกต้องแทน "รออนุมัติ" */
const NO_PORTAL_TYPES = []; // บริษัทประกันภัยมีพอร์ทัลแล้ว (grant_insurance_i1.sql)
// portals whose backend accepts a staff (organization_member) login
const STAFF_PORTALS = {
  coop: 'Cooperative', dairy: 'Cooperative', lender: 'Lender', logistics: 'Logistics', machinery: null, dryingyard: 'DryingYardService',
  biomassproducer: 'BiomassProducer', biomassbuyer: 'BiomassBuyer',
  savingscoop: null, // สหกรณ์ออมทรัพย์ หรือ สหกรณ์เครดิตยูเนี่ยน
  agent: 'ProvincialAgent', // ทีมของ CEO จังหวัด (agent.*)
};

const STATUS_RANK = { Verified: 2, Pending: 1, Rejected: 0 };

/** org's business roles → { portalKey: 'ready' | 'pending' } */
async function orgPortals(c, orgId) {
  const org = (await c.query('SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId])).rows[0];
  if (!org) return { org: null, portals: {} };
  const roles = (await c.query('SELECT role_type, status FROM identity.organization_role WHERE org_id = $1', [orgId])).rows;
  // org_type itself counts as a role for the portals that check org_type
  // (fertilizer mixing, farmer aid fund, community enterprise)
  // and comes first, so a bundle org (กองทุนสงเคราะห์ / วิสาหกิจชุมชน) sees its own portal at the top
  const primary = roles.find((r) => r.role_type === org.org_type) || { role_type: org.org_type, status: org.kyb_status };
  roles.splice(roles.indexOf(primary) >= 0 ? roles.indexOf(primary) : 0, roles.indexOf(primary) >= 0 ? 1 : 0);
  roles.unshift(primary);
  const out = {};
  roles.forEach((r) => {
    if (r.status === 'Rejected') return;
    const ready = r.status === 'Verified' && org.kyb_status === 'Verified';
    (ROLE_PORTALS[r.role_type] || []).forEach((k) => {
      if (!out[k] || (ready && out[k] !== 'ready')) out[k] = ready ? 'ready' : 'pending';
    });
  });
  // A feed mill is a buyer with an active feed mill receiving point. No extra permissions.
  if (out.buyer === 'ready') {
    try {
      const feed = await c.query(
        `SELECT EXISTS (SELECT 1 FROM procurement.receiving_point p
          JOIN procurement.buyer_factory f ON f.point_id = p.point_id
          WHERE p.org_id = $1 AND p.active AND f.factory_type = 'feed_mill') AS has_feed_mill,
          EXISTS (SELECT 1 FROM procurement.receiving_point p
          JOIN procurement.buyer_factory f ON f.point_id = p.point_id
          WHERE p.org_id = $1 AND p.active AND f.factory_type = 'processing_plant'
            AND p.name ILIKE ANY (ARRAY['%แป้งมัน%', '%starch%'])) AS has_starch_mill,
          EXISTS (SELECT 1 FROM procurement.receiving_point p
           JOIN procurement.buyer_factory f ON f.point_id=p.point_id
           JOIN identity.organization o ON o.org_id=p.org_id
           WHERE p.org_id=$1 AND p.active AND f.factory_type='processing_plant'
           AND concat_ws(' ',p.name,o.org_name) ILIKE ANY(ARRAY['%ปาล์ม%','%palm oil%','%palm mill%'])) AS has_palm_mill,
          EXISTS (SELECT 1 FROM procurement.receiving_point p
          JOIN procurement.buyer_factory f ON f.point_id = p.point_id
          WHERE p.org_id = $1 AND p.active AND f.factory_type = 'processing_plant'
            AND (p.name ILIKE ANY (ARRAY['%ผัก%', '%ผลไม้%', '%fruit%', '%vegetable%'])
              OR EXISTS (SELECT 1 FROM identity.organization o WHERE o.org_id=p.org_id
                AND o.org_name ILIKE ANY (ARRAY['%ผัก%', '%ผลไม้%', '%fruit%', '%vegetable%'])))) AS has_produce_plant`, [orgId],
      );
      if (feed.rows[0]?.has_feed_mill) out.feedmill = 'ready';
      if (feed.rows[0]?.has_starch_mill) out.starchmill = 'ready';
      if (feed.rows[0]?.has_palm_mill) out.palmmill = 'ready';
      if (feed.rows[0]?.has_produce_plant) out.produceplant = 'ready';
    } catch (err) {
      if (err.code !== '42P01') throw err;
    }
  }
  // dairy partner portal: any org a dairy cooperative has linked as a partner, or with a processor profile
  try {
    const dp = await c.query(
      `SELECT (EXISTS (SELECT 1 FROM dairy.partner WHERE linked_org_id = $1 AND active)
            OR EXISTS (SELECT 1 FROM dairy.processor_profile WHERE org_id = $1)) AS yes`, [orgId],
    );
    if (dp.rows[0].yes && org.kyb_status === 'Verified') out.dairypartner = 'ready';
  } catch (err) {
    if (err.code !== '42P01') throw err; // dairy schema not installed
  }
  return { org, portals: out };
}

/** ที่พักและรถเช่าใช้บทบาทเดียวกัน: แสดงเฉพาะบริการที่เลือกตอนสมัครหรือเปิดไว้แล้ว · ยังไม่มีเลย = แสดงทั้งคู่ */
async function bookingPortals(c, orgId, modes, portals) {
  if (!portals.booking && !portals.rental) return;
  const want = new Set(modes.filter((m) => ['booking', 'rental'].includes(m)));
  if ((await c.query("SELECT to_regclass('market.branch') IS NOT NULL AS ok")).rows[0].ok) (await c.query("SELECT DISTINCT kind FROM market.branch WHERE org_id = $1 AND kind IN ('stay', 'rental')", [orgId])).rows.forEach((x) => want.add(x.kind === 'stay' ? 'booking' : 'rental'));
  if (want.size) ['booking', 'rental'].filter((k) => !want.has(k)).forEach((k) => { delete portals[k]; }); // eslint-disable-line no-param-reassign
}

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  const { subjectType, subjectId } = req.subject;
  try {
    // สมาชิกที่ยังไม่เปิดบริการ (grant_national_member_m2.sql) → หน้าบัญชีสมาชิก
    if (subjectType === 'member') {
      const [m, home] = await withServiceRole(async (c) => { const f = await require('../lib/family').setting(c); const r = (await c.query(`SELECT display_name, member_type FROM membership.member WHERE member_id = $1 AND status = 'active'`, [subjectId])).rows[0]; return [r, Boolean(r && r.member_type === 'individual' && f && f.open)]; }); // eslint-disable-line global-require
      return res.json({ subject_type: subjectType, display_name: m ? m.display_name : null, org_name: null, kyb_status: null, org_type: null, no_portal_type: false,
        portals: m ? [...(home ? [{ key: 'household', status: 'ready', name_th: 'สมาชิกทั่วไป', desc_th: 'ซื้ออาหารเข้าบ้าน และสั่งให้คนในครอบครัว', icon: '🏡', url: 'consumer.html?as=member', storage_key: 'agrolink_member_session' }] : []), { key: 'member', status: 'ready', name_th: 'บัญชีสมาชิก', desc_th: 'เลขสมาชิกและการเปิดบริการ', icon: '🪪', url: 'member.html', storage_key: 'agrolink_member_session' }] : [] });
    }
    const result = await withSessionContext(subjectType, subjectId, async (c) => {
      if (subjectType === 'farmer') {
        const f = (await c.query('SELECT full_name FROM identity.farmer WHERE farmer_id = $1', [subjectId])).rows[0];
        return { display_name: f ? f.full_name : null, portals: { farmer: 'ready' } };
      }
      if (subjectType === 'government_officer') {
        const g = (await c.query('SELECT full_name, department_code FROM identity.government_officer WHERE officer_id = $1 AND status = $2', [subjectId, 'Active'])).rows[0];
        if (!g) return { display_name: null, portals: {} };
        return { display_name: g.full_name, portals: g.department_code === 'OAE' ? { oae: 'ready' } : { gov: 'ready' } };
      }
      if (subjectType === 'organization') {
        const { org, portals: base } = await orgPortals(c, subjectId);
        // พอร์ทัลของประเภทที่เลือกตอนสมัคร ขึ้นเป็นรายการแรก (memberCatalog mode) · ขนส่งอิสระเข้าดูสถานะและยื่นเอกสารได้ระหว่างรอตรวจ · การอนุมัติผู้ให้บริการแยกอยู่ใน carrierPortals
        const modes = org && org.kyb_status !== 'Rejected' ? await carrierModes(c, subjectId) : [];
        const portals = { ...Object.fromEntries(modes.map((m) => [m, m === 'independent' || org.kyb_status === 'Verified' ? 'ready' : 'pending'])), ...base };
        await bookingPortals(c, subjectId, modes, portals);
        if (org && (await c.query("SELECT to_regclass('logistics.join_application') AS installed")).rows[0].installed &&
            (await c.query("SELECT 1 FROM logistics.join_application WHERE org_id=$1 AND person_type='individual'",[subjectId])).rowCount) {
          portals.independent = 'ready'; // access to application status only; dispatch has its own approval
        }
        // Owner accounts only. Forwarder approval is checked separately by multimodal.
        if (org && org.kyb_status === 'Verified') {
          if ((await c.query("SELECT to_regclass('multimodal.carrier_profile') AS installed")).rows[0].installed) {
            const profiles = await c.query('SELECT mode FROM multimodal.carrier_profile WHERE org_id=$1',[subjectId]);
            for (const {mode} of profiles.rows) if (['rail','ocean','air'].includes(mode)) portals[mode]='ready';
          }
          if (portals.logistics === 'ready') portals.shipping = 'ready';
          else if (await require('../lib/multimodal').ready(c)) {
            const fw = await c.query('SELECT 1 FROM multimodal.forwarder WHERE org_id = $1', [subjectId]);
            if (fw.rows.length) portals.shipping = 'ready';
          }
        }
        return { display_name: org ? org.org_name : null, kyb_status: org ? org.kyb_status : null, org_type: org ? org.org_type : null, portals };
      }
      if (subjectType === 'organization_member') {
        const m = (await c.query(
          `SELECT m.org_id, m.full_name, m.status, sr.role_code FROM identity.organization_member m
             LEFT JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id
            WHERE m.member_id = $1`, [subjectId],
        )).rows[0];
        if (!m || m.status !== 'Active') return { display_name: null, portals: {} };
        const allowed = STAFF_ROLE_TO_BUSINESS_ROLES[m.role_code];
        const { org, portals } = await orgPortals(c, m.org_id);
        const staffPortals = {};
        Object.entries(portals).forEach(([k, st]) => {
          if (!(k in STAFF_PORTALS)) return;
          const need = STAFF_PORTALS[k];
          const ok = allowed === null || (Array.isArray(allowed) && (need === null
            ? allowed.some((r) => (ROLE_PORTALS[r] || []).includes(k))
            : allowed.includes(need)));
          if (ok) staffPortals[k] = st;
        });
        return { display_name: m.full_name, org_name: org ? org.org_name : null, portals: staffPortals };
      }
      return { display_name: null, portals: {} };
    });
    const portals = Object.entries(result.portals)
      .sort((a, b) => STATUS_RANK[b[1] === 'ready' ? 'Verified' : 'Pending'] - STATUS_RANK[a[1] === 'ready' ? 'Verified' : 'Pending'])
      .map(([key, status]) => ({ key, status, ...PORTALS[key] }));
    return res.json({ subject_type: subjectType, display_name: result.display_name, org_name: result.org_name || null, kyb_status: result.kyb_status || null,
      org_type: result.org_type || null, no_portal_type: NO_PORTAL_TYPES.includes(result.org_type), portals });
  } catch (err) {
    return next(err);
  }
});

module.exports = { router, PORTALS, ROLE_PORTALS, orgPortals };
