require('dotenv').config();

const express = require('express');
const cors = require('cors');

const authRouter = require('./routes/auth');
const farmerRouter = require('./routes/farmer');
const lenderRouter = require('./routes/lender');
// coopLending.js — สินเชื่อระหว่างสหกรณ์ (สหกรณ์ออมทรัพย์ → สหกรณ์การเกษตร), grant_coop_lending.sql
const coopLendingRouters = require('./routes/coopLending');
const buyerRouter = require('./routes/buyer');
const adminRouter = require('./routes/admin');
const machineryRouter = require('./routes/machinery');
const organizationRouter = require('./routes/organization');
const inputSupplierRouter = require('./routes/inputsupplier');
const biomassRouter = require('./routes/biomass');
const biomassBuyerRouter = require('./routes/biomassbuyer');
const marketVenueRouter = require('./routes/marketvenue');
const contentRouter = require('./routes/content');
// traffic.js — public marketing-site page-view counter, surfaced on the
// admin portal (see backend/db/grant_web_traffic.sql, frontend/js/track.js
// and GET /admin/traffic-summary in admin.js). Its own prefix ('/traffic'),
// not '/about' alongside contentRouter, even though both are fully public/
// no-auth -- content.js is read-only GETs of page copy, this is a public
// WRITE endpoint (POST /traffic/track), which deserves to be visually
// distinct in this list of mounts.
const trafficRouter = require('./routes/traffic');
const stageCalendarRouter = require('./routes/stagecalendar');
const fertilizerRouter = require('./routes/fertilizer');
const fertilizerMixingRouter = require('./routes/fertilizermixing');
const carbonRouter = require('./routes/carbon');
const farmerMachineryRouter = require('./routes/farmermachinery');
const farmerVenueRouter = require('./routes/farmervenue');
const coopCollectionRouter = require('./routes/coopcollection');
const plotAiRouters = require('./routes/plotai');
const dairyDirectoryRouters = require('./routes/dairydirectory');
const portalsRouter = require('./routes/portals');
const governmentRouter = require('./routes/government');
// oae.js — สศก. (Office of Agricultural Economics) Data Portal, the
// officer-facing half of grant_oae_data_portal.sql's oae.* schema. A
// government_officer subject too (same as governmentRouter above), but
// gated to department_code='OAE' inside the route file itself, so its own
// prefix rather than sharing '/gov' — an OAE officer and a CPD officer are
// both government_officer subjects but have no routes in common.
const oaeRouter = require('./routes/oae');
const storageRouter = require('./routes/storage');
// procurement.js — RFQ/RFP (Request for Proposal / Request for Quote)
// cross-portal marketplace (see backend/db/grant_rfq_marketplace.sql).
// Subject-type agnostic (both farmer and organization JWTs are accepted
// on the same endpoints, gated per-handler), so its own prefix rather
// than sharing any one portal's mount.
const procurementRouter = require('./routes/procurement');
// groupbuy.js — Group Buy (รวมออเดอร์ประมูลร่วมของสหกรณ์, see
// GROUP_BUY_ARCHITECTURE.md). Shares the '/procurement' prefix with
// procurement.js above (same "more than one router on one prefix" idiom
// fertilizer.js uses with farmer.js on '/farmer') rather than growing
// procurement.js further or inventing a separate prefix for what is
// really just a collection layer in front of the same RFQ/Auction tables.
const groupBuyRouter = require('./routes/groupbuy');
// offlinePayment.js — บันทึกการจ่ายเงินนอกระบบ (โอนจริงผ่านธนาคาร + หลักฐาน, ผู้รับยืนยัน)
// ใช้ prefix '/procurement' เช่นกัน · ต้อง mount ก่อน groupBuyRouter เพราะ groupbuy.js
// ใช้ requireOrganization กับทุกคำขอที่ผ่าน ซึ่งจะกันเกษตรกร (ผู้ออก PO ได้) ไม่ให้แจ้งโอน
const offlinePaymentRouter = require('./routes/offlinePayment');
// groupBuyFulfillment.js — ประกาศประมูลรวมออเดอร์ (ผู้ซื้อทุกราย), ผู้ขนส่งเสนอค่าขนส่ง, ใบส่งสินค้ารายผู้ซื้อ
// ใช้โดยผู้ขาย/ผู้ขนส่งด้วย จึงต้อง mount ก่อน groupBuyRouter (ซึ่งรับเฉพาะสหกรณ์)
const groupBuyFulfillmentRouter = require('./routes/groupBuyFulfillment');
// แผนเที่ยวรถ/รถ/คนขับ/สถานะการส่งมอบ ของงานขนส่งประมูลรวมออเดอร์ (grant_group_buy_shipment.sql) — ผู้ขนส่งใช้ จึง mount ก่อน groupBuyRouter
const groupBuyShipmentRouter = require('./routes/groupBuyShipment');
// ตรวจรับคุณภาพ + ปรับราคาตามสูตร (ระยะ 2 ส่วน A) — grant_group_buy_quality.sql
const groupBuyQualityRouter = require('./routes/groupBuyQuality');
// ข้อโต้แย้ง · แล็บอิสระ · คืนสินค้า · เคลม · คะแนนความเป็นธรรม (ระยะ 2 ส่วน B) — grant_group_buy_dispute.sql
const groupBuyDisputeRouter = require('./routes/groupBuyDispute');
// หยงดิจิทัล: รอบจัดหาข้าวสารจากหลายโรงสีส่งผู้ส่งออก (grant_rice_sourcing.sql) — พอร์ทัล frontend/ricetrade/
const ricetradeRouter = require('./routes/ricetrade');
// farmer360.js — Farmer 360° View (see FARMER_360_ARCHITECTURE.md).
// Generic across ANY verified organization (same "own prefix, not
// portal-scoped" reasoning as procurement.js above) — used by the
// Cooperative, Lender, and VillageFund portals in this pass.
const farmer360Router = require('./routes/farmer360');
const villageFundRouter = require('./routes/villagefund');
// logistics.js — Logistics org self-service portal (see
// grant_logistics_portal.sql). A brand new org-facing portal for a
// self-registered org_type='Logistics' trucking company to see/act on
// shipments a cooperative has linked its carrier record to — its own
// prefix, distinct from '/coop' (coopcollection.js), which is the
// cooperative's own side of the exact same logistics.* schema.
const logisticsRouter = require('./routes/logistics');

// aquaculture.js — Auction Place: shrimp sealed-bid forward auction (see
// SHRIMP_AUCTION_ARCHITECTURE.md). Subject-type agnostic (farmer pond
// owners open/manage auctions, organization Buyers bid), same reasoning as
// procurement.js above — its own prefix, not scoped to one portal.
const aquacultureRouter = require('./routes/aquaculture');

// support.js — Support Chat Widget (see grant_support_chat.sql). Subject-
// type agnostic (every JWT subject type except 'platform' — farmer,
// organization, organization_member, government_officer — can message
// support), same "own prefix, not portal-scoped" reasoning as
// procurement.js/farmer360.js above. The admin (platform) side lives
// under /admin/support/* in admin.js instead, not its own prefix.
const supportRouter = require('./routes/support');

// Carbon Module, Phase 1 (see backend/db/grant_carbon_module_portal_
// aggregation.sql and backend/src/lib/carbonAggregation.js). Three
// separate route files, one per portal org_type, per explicit user
// decision ("แยก 3 ไฟล์") — each with its own copy-pasted requireXOrg()
// gate and its own mount prefix, distinct from '/coop' (coopcollection.js)
// and '/villagefund' (villagefund.js, Farmer 360° only).
const coopCarbonRouter = require('./routes/coopcarbon');
const communityEnterpriseCarbonRouter = require('./routes/communityenterprisecarbon');
const villageFundCarbonRouter = require('./routes/villagefundcarbon');
const buyerCarbonRouter = require('./routes/buyercarbon');

// Straw Mushroom Hub — โปรแกรมบริหารจัดการการผลิตเห็ดฟางครบวงจร (see
// backend/db/grant_straw_mushroom.sql). Four routers, one per caller type:
// the cooperative hub (organization/staff JWT), its members (farmer JWT,
// mobile page), linked external partners (organization JWT: biomass/spawn
// sellers, buyers, transporters), and IoT devices (X-Device-Key, no JWT).
const mushroomRouter = require('./routes/mushroom');
const mushroomMemberRouter = require('./routes/mushroommember');
const mushroomPartnerRouter = require('./routes/mushroompartner');
const mushroomIotRouter = require('./routes/mushroomiot');
// แพลตฟอร์มบริหารโคนมแห่งชาติ (National Dairy Management Platform) (ดู backend/db/
// grant_dairy_cooperative.sql): สหกรณ์ /dairy, สมาชิก /dairy-member, คู่ค้า
// (โรงงาน ผู้ขายอาหารสัตว์ สัตวแพทย์ ผู้ซื้อผลิตภัณฑ์) /dairy-partner,
// อุปกรณ์ IoT /dairy-iot, Dashboard นโยบายภาครัฐ /dairy-gov และหน้ายืนยัน
// รับนมโรงเรียนแบบไม่ต้อง login /dairy-public.
const dairyRouter = require('./routes/dairy');
const dairyMemberRouter = require('./routes/dairymember');
const dairyPartnerRouter = require('./routes/dairypartner');
const { iot: dairyIotRouter, pub: dairyPublicRouter } = require('./routes/dairyiot');
const dairyGovRouter = require('./routes/dairygov');
const dairyImportQuota = require('./routes/dairyImportQuota');

const app = express();

// `cors()` with no options reflects every origin but sends a literal
// `Access-Control-Allow-Origin: *`. That breaks any cross-origin request
// the browser sends in credentialed mode -- browsers refuse a wildcard
// Allow-Origin together with credentials:'include', and fail the request
// at the CORS-preflight stage before it ever reaches a route handler.
// This bit the public page-view beacon (frontend/js/track.js, POST
// /traffic/track): navigator.sendBeacon() always sends cross-origin
// requests with credentials:'include' (not something the caller can turn
// off), so every beacon's OPTIONS preflight against agrolinkthai.com was
// rejected client-side -- traffic.page_view stayed empty even though the
// route/schema/grants were all correct. `origin: true` reflects the
// request's actual Origin header instead of '*', and `credentials: true`
// adds the matching Access-Control-Allow-Credentials header, which
// together satisfy that browser check for any credentialed request.
// Functionally this still allows every origin (same openness as before)
// -- the app has no cookie-based auth (see middleware/requireAuth.js,
// Authorization: Bearer <jwt>), so there is nothing new exposed by also
// allowing credentials.
// 2026-11-30: จำกัด CORS เฉพาะโดเมนของ AgroLink (เดิม origin: true = ทุกเว็บเรียก API ได้)
// + security headers + จำกัดจำนวนคำขอต่อ IP — ดู src/lib/httpSecurity.js (เพิ่มโดเมนด้วย CORS_ALLOWED_ORIGINS)
const httpSecurity = require('./lib/httpSecurity');

app.disable('x-powered-by');
app.use(httpSecurity.securityHeaders);
app.use(cors(httpSecurity.corsOptions()));
app.use(httpSecurity.createRateLimiter());
// LINE webhook verifies an HMAC over the RAW body, so it is mounted before
// express.json() and parses its own body (src/routes/line.js).
const lineRouter = require('./routes/line');

app.use('/line', lineRouter.router);
// Default express.json() body limit is 100kb — too small for
// POST /machinery/photos, which posts a base64 data: URL (no object
// storage/CDN exists in this sandbox, see grant_machinery_marketplace.sql).
// 5mb comfortably covers that route's own ~3MB payload cap without opening
// the door to arbitrarily large request bodies elsewhere.
app.use(express.json({ limit: '5mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/v1/logistics')) req.rawBody = buf; } })); // เนื้อหาดิบไว้ตรวจลายเซ็นของคู่ค้า

// Simple request log — helps when eyeballing the RLS-isolation tests later.
app.use((req, _res, next) => {
  console.log(`[http] ${req.method} ${req.path}`);
  next();
});

// AgroLink WorkOS — ระบบบริหารงานภายในบริษัท (grant_workos.sql, src/routes/workos.js) — token แยกจากแพลตฟอร์ม
app.use('/workos', require('./routes/workos'));

// รูปสาธารณะจาก object storage (Cloudflare R2) — src/routes/media.js
app.use('/media', require('./routes/media'));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'agrolink-farmer-portal-api', storage: require('./lib/storage').driverName() });
});
// สถานะงานตั้งเวลา (src/lib/jobs.js) — ไม่มีข้อมูลผู้ใช้ ใช้ตั้ง uptime monitor ว่างานยังเดินอยู่
app.get('/health/jobs', (_req, res) => {
  const jobsLib = require('./lib/jobs');
  res.set('Cache-Control', 'no-store').json({ enabled: jobsLib.enabled(), jobs: jobsLib.status() });
});

// portals.js — GET /auth/my-portals for the single login box on login.html
app.use('/auth/my-portals', portalsRouter.router);
// authn.js — เข้าสู่ระบบจริง: OTP ทางมือถือ + LINE Login + ผู้ดูแลรายบุคคลพร้อม MFA (grant_auth_login.sql)
app.use('/auth', require('./routes/authn'));
app.use('/auth', authRouter);
const inspectionFeedback = require('./routes/inspectionFeedback');
app.use('/inspections', inspectionFeedback.app);
app.use('/local-tariff/agent',require('./routes/localTariff').agent);
app.use('/local-tariff/admin',require('./routes/localTariff').admin);
app.use('/admin/inspections', inspectionFeedback.admin);
const urgentSale = require('./routes/urgentSale');
app.use('/urgent-sales', urgentSale.publicApi);
app.use('/admin/urgent-sales', urgentSale.admin);
app.get('/agent/urgent-sales', require('./middleware/auth').requireAuth, urgentSale.revenue);
app.use('/nextgen77', require('./routes/nextgen77'));
// ldd.js — ข้อมูลดินกรมพัฒนาที่ดินสำหรับปุ๋ยสั่งตัด (grant_fertilizer_ldd.sql).
// Mounted before '/farmer' and '/admin' for the same reason as plotai.js.
const lddRouters = require('./routes/ldd');

// แพ็กเกจพอร์ทัลเกษตรกร ฟรี/Pro/Max (grant_farmer_plans.sql) — ล็อกเมนูตามแพ็กเกจ (402) ก่อน router ของ /farmer และ /insure
const farmerPlan = require('./lib/farmerPlan');
const farmerPlanRouters = require('./routes/farmerPlan');
// ระบบขนส่งรวม ช่วง 2: พนักงานบริษัทขนส่ง (lib/logisticsStaff.js) — ตรวจบทบาทก่อนทุกเส้นทางที่พอร์ทัลขนส่งใช้
app.use(['/logistics', '/queue-owner', '/route-owner', '/hub', '/transport-network', '/transport-finance', '/procurement', '/storage/upload'], require('./lib/logisticsStaff').gate());
app.use('/farmer/plan', farmerPlanRouters.farmer);
app.use('/admin', farmerPlanRouters.admin);
app.use('/farmer', farmerPlan.gate('/farmer'));
app.use('/insure', farmerPlan.gate('/insure'));
// แพ็กเกจพอร์ทัลผู้จำหน่ายปัจจัยการผลิต ฟรี/Pro/Max (grant_supplier_plans.sql) — ล็อกก่อน router ของ /inputsupplier และ /procurement
const supplierPlan = require('./lib/supplierPlan');
const supplierPlanRouters = require('./routes/supplierPlan');
app.use('/supplier-plan', supplierPlanRouters.supplier);
app.use('/admin', supplierPlanRouters.admin);
app.use('/inputsupplier', supplierPlan.gate('/inputsupplier'));
app.use('/procurement', supplierPlan.gate('/procurement'));
app.use('/district-market', require('./routes/districtMarket').router);
app.use('/market-seller', require('./lib/marketStaff').gate(), require('./routes/marketSeller'), require('./routes/marketSales'), require('./routes/marketPick'), require('./routes/marketPromo'), require('./routes/marketCash'), require('./routes/marketRounds'), require('./routes/marketTails').router, require('./routes/marketWater').router, require('./routes/marketFuel').router, require('./routes/marketProof').router, require('./routes/sellerAI').router, require('./routes/marketRfq').seller, require('./routes/marketService').seller); // ร้านค้าในตลาดหลายหมวด ช่วง 1 (grant_market_core_mk1.sql)
app.use('/market', require('./routes/marketBuyer'), require('./routes/marketRfq').buyer, require('./routes/marketSourcing').buyer, require('./routes/marketService').buyer, require('./routes/buyerHelper'), require('./routes/myShop').buyer); // ผู้ซื้อ: สินค้า ใบเสนอราคา คำสั่งซื้อ (grant_market_order_mk2.sql)
app.use('/stay-host', require('./lib/marketStaff').gate('/stay-host', require('./lib/stayStaff').allowed), require('./routes/stayHost'), require('./routes/rentalHost')); // พอร์ทัลผู้ให้บริการที่พักและรถเช่า (grant_market_stay_mk8.sql · grant_market_rental_mk9.sql)
app.use('/stays', require('./routes/stays')); // ผู้จองที่พัก และการจองทุกชนิด
app.use('/rentals', require('./routes/rentals')); // ผู้เช่ารถ: ค้นหาและขอราคา
app.use('/admin/market/ai', require('./routes/sellerAI').admin); // ผู้ช่วย AI ของผู้ขาย: สวิตช์ งบ ร้านที่เปิด (grant_market_ai_mk11.sql)
app.use('/admin/market/proofs', require('./routes/marketProof').admin); // ตรารับรอง ที่มา และตลาดสุขภาพรายอำเภอ (grant_market_healthy_hp1.sql)
app.use('/admin/market/fuel', require('./routes/marketFuel').admin); // เอกสารสิทธิ์ขายเชื้อเพลิงและชนิดที่เปิดขาย (grant_market_fuel_mk10.sql)
app.use('/admin/market/stays', require('./routes/adminStay')); // อนุมัติที่พัก และเรื่องการจองที่ส่งให้ทีมงานตัดสิน
app.use('/shop-quote', require('./routes/myShop').guest); // ร้านตอบราคาจากลิงก์ ไม่ต้องมีบัญชี (grant_market_my_shop_ms1.sql)
app.use('/seller-invite', require('./routes/myShop').invite); // ร้านตอบลิงก์ชวนเข้าระบบ (grant_origin_seller_or1.sql)
app.use('/shop-order', require('./routes/myShop').order); // ร้านยืนยันคำสั่งซื้อจากลิงก์ (grant_market_my_shop_ms2.sql)
app.use('/store', require('./routes/store')); // ลิงก์ร้านสมาชิกและห้องเย็น ไม่ต้องเข้าสู่ระบบ (grant_market_store_cs1.sql)
app.use('/stall-map', require('./routes/stallMap')); app.use('/stall-live', require('./routes/stallLive')); app.use('/stall', require('./routes/smartStall')); // หน้าร้านจาก QR ของแผง ไม่ต้องเข้าสู่ระบบ (grant_market_smart_stall_ss1.sql)
app.use('/market-lot', require('./routes/adminMarketQuality').publicLot); // QR บนกล่อง (grant_market_fresh_mk3.sql)
app.use('/admin/market/quality', require('./routes/adminMarketQuality').router);
app.use('/market-tech', require('./routes/marketService').tech); // หน้าของช่าง เปิดด้วยลิงก์ส่วนตัว (grant_market_appliance_mk7.sql)
app.use('/admin/market/service', require('./routes/marketService').admin); // เคลมที่ส่งให้ทีมงานตัดสิน และทะเบียนเลขเครื่อง
app.use('/admin/market/sourcing', require('./routes/marketSourcing').admin); // จัดซื้ออัจฉริยะ (grant_market_sourcing_sp1.sql)
app.use('/admin/market/rfqs', require('./routes/marketRfq').admin); // ขอราคาและรวมซื้อ (grant_market_build_mk6.sql)
app.use('/admin/market/tanks', require('./routes/marketWater').admin); // ถังและมัดจำที่ส่งให้ทีมงานตัดสิน (grant_market_water_mk5.sql)
app.use('/admin/market/tails', require('./routes/marketTails').admin); // เปิดท้ายตู้ (grant_market_tail_mk4.sql)
app.use('/admin/market/orders', require('./routes/adminMarketOrders').orders); app.use('/admin/market-fees', require('./routes/adminMarketOrders').fees);
app.use('/family', require('./routes/family').router); // ดูแลคนที่บ้าน (grant_longevity_family_lv1.sql)
app.use('/admin/family', require('./routes/family').admin);
app.use('/admin/market', require('./routes/adminMarket')); // หมวดสินค้าและสวิตช์เปิดปิด
app.use('/farmer/ldd', lddRouters.farmer);
app.use('/admin/ldd', lddRouters.admin);

app.use('/farmer', farmerRouter);
// stagecalendar.js (crop-cycle/stage endpoints) and fertilizer.js (soil
// test, fertilizer-formula calculator, and fertilizer-mixing-order
// endpoints) are BOTH additional farmer-facing route files sharing the
// same /farmer prefix as farmerRouter above — Express dispatches by exact
// path match across all three in registration order, and none of their
// route paths collide (verified: no two of farmer.js/stagecalendar.js/
// fertilizer.js define the same sub-path), so mounting all three at
// '/farmer' is safe and is what frontend/js/crop-cycle.js,
// frontend/js/fertilizer-calculator.js, and
// frontend/js/fertilizer-mixing-marketplace.js all already assume.
app.use('/farmer', stageCalendarRouter);
app.use('/farmer', fertilizerRouter);
// carbon.js (AWD water-log + carbon-credit-estimate endpoints, all under
// /farmer/carbon/*) — same shared-'/farmer'-prefix pattern as above; no
// path collision with farmer.js/stagecalendar.js/fertilizer.js (none of
// them use a /carbon/* sub-path).
app.use('/farmer', carbonRouter);
// farmermachinery.js (machinery/drying-yard service booking — browse
// providers, book, view own bookings, cancel) — same shared '/farmer'
// prefix pattern as above; no path collision with the other four farmer
// route files (none of them define a /machinery-* sub-path).
app.use('/farmer', farmerMachineryRouter);
// farmervenue.js — farmer-facing "หาที่ขายสินค้า" browsing/booking routes,
// restored after being accidentally deleted with no replacement in commit
// 6be68c3 (see that file's own header comment). Same shared '/farmer'
// prefix pattern as farmermachinery.js above; no path collision (no other
// farmer route file defines a /venue-* sub-path).
app.use('/farmer', farmerVenueRouter);
app.use('/lender', lenderRouter);
app.use('/buyer', buyerRouter);
// plotai.js — AgroLink SatAI กลุ่มที่ 1 (crop / planting & harvest dates /
// yield forecast / anomaly checks per plot, see lib/plotAI.js and
// db/grant_plot_ai.sql). Mounted BEFORE '/coop' and '/admin' so these
// paths are answered here instead of first passing through those routers'
// own middleware.
// แพ็กเกจพอร์ทัลสหกรณ์ T1 (grant_coop_plans_t1.sql · lib/coopPlan.js): ล็อกเมนูตามแพ็กเกจ ก่อนถึง router ของเมนูนั้น
// ตอบ 402 plan_required / plan_read_only · มีผลเฉพาะองค์กรที่เป็นสหกรณ์ (องค์กรอื่นที่ใช้ /farmer360 ผ่านตามเดิม)
const coopPlanLib = require('./lib/coopPlan');
[['/coop/warehouse', 'warehouse'], ['/coop/processing', 'processing'], ['/coop/logistics', 'logistics'], ['/coop/trace', 'trace'],
  ['/farmer360', 'farmer360'], ['/coop/finance', 'finance'], ['/coop/capital-topup', 'finance'],
  ['/coop/satellite', 'satellite'], ['/coop/plot-ai', 'plot_ai'], ['/coop-carbon', 'carbon'], ['/mushroom', 'mushroom'],
].forEach(([path, feature]) => app.use(path, coopPlanLib.gate(feature)));
// เมนูแพลตฟอร์มบริหารโคนม: เฉพาะสหกรณ์ที่ทีมงานกำหนดเป็นสหกรณ์โคนม (grant_coop_dairy_flag.sql) — ครอบ /dairy และ /dairy/market-directory
app.use('/dairy', coopPlanLib.gateDairy());
app.use('/coop-plan', require('./routes/coopPlan'));
app.use('/admin', require('./routes/adminCoopPlans'));
// แพ็กเกจพอร์ทัลสหกรณ์ T2 — เรียกใช้เครื่องจักรกลเกษตร (ทุกแพ็กเกจ) + ค่าธรรมเนียมผู้ให้บริการ/ส่วนแบ่งสหกรณ์
app.use('/coop-machinery', require('./routes/coopMachinery'));
app.use('/admin', require('./routes/adminMachineryFees'));
// แพ็กเกจพอร์ทัลสหกรณ์ T3 — ค่าธรรมเนียมการขายข้าวตามแพ็กเกจ + ส่วนแบ่งรายได้คาร์บอน (Max)
app.use('/coop-fees', require('./routes/coopFees'));
app.use('/admin', require('./routes/adminCoopFees'));
// ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (grant_market_open_approval.sql)
app.use('/admin', require('./routes/adminMarketApproval'));
app.use('/admin', require('./routes/adminTransportPricing'));
app.use('/admin', require('./routes/fleetCalendar').admin);
app.use('/admin/truck-queues/bills', require('./routes/queueBill').admin); // เปิดใบส่งของทีละคิว (grant_queue_bills_mh1.sql)
app.use('/admin/truck-queues/program', require('./routes/queueBill').adminProgram); // ผลโครงการมหาชัยเทียบเป้าหมาย (grant_queue_program_mh4.sql)
app.use('/admin/truck-queues/returns', require('./routes/queueBill').adminReturn); // เงื่อนไขเที่ยวกลับ (grant_queue_return_mh3.sql)
app.use('/admin/truck-queues/freight-asks', require('./routes/freightAsk').admin); // คิวที่ AgroLink ดูแลเอง
app.use('/admin', require('./routes/truckQueue').admin);
app.use('/admin', require('./routes/transportRoutes').admin);
app.use('/admin', require('./routes/dispatchAdmin').admin);
app.use('/admin', require('./routes/adminTruckTier').admin); // รถประจำ/รถทั่วไป: ค่าสมาชิก ค่าบริหาร เสนอราคาก่อน
app.use('/admin', require('./routes/transportBackup').admin);
app.use('/api/v1/logistics', require('./routes/partnerApi')); // คู่ค้าเชื่อมระบบ (LG10)
const carriers = require('./routes/carrierPortals');
app.use('/api/v1/carriers', carriers.member);
app.use('/admin/multimodal/carriers', carriers.admin);
carriers.install().catch(err => console.error('[carrier-portals] installation failed', err.message));
app.use('/api/v1/multimodal', require('./routes/multimodal').member); // ขนส่งหลายรูปแบบ (grant_multimodal_quote_mm1.sql)
app.use('/admin/multimodal', require('./routes/multimodal').admin);
app.use('/admin/multimodal-fees', require('./routes/multimodal').fees);
app.use('/partner-api', require('./routes/partnerPortal'));
app.use('/admin/partner-api', require('./routes/partnerPortal').admin);
app.use('/driver-work', require('./routes/driverWork')); // หน้าคนขับเดียวทุกงาน (LG5)
app.use('/transport-join', require('./routes/transportJoin').router); // ใบสมัครรถรายบุคคล (UT1)
app.use('/admin', require('./routes/transportJoin').admin);
app.use('/local-delivery', require('./routes/localDelivery').router); // เรียกรถในพื้นที่ (UT2)
app.use('/admin', require('./routes/localDelivery').admin);
app.use('/transport-network', require('./routes/transportBackup'));
// ช่วง 6: ศูนย์รับส่งสินค้า และหน้าสแกน QR (grant_logistics_hub_lg6.sql)
app.use('/transport-network', require('./routes/hub').open);
app.use('/hub', require('./routes/hub').owner);
app.use('/admin/hubs', require('./routes/hub').admin);
app.use('/transport-network', require('./routes/border'));   // งานข้ามแดน (LG8)
app.use('/admin/borders', require('./routes/border').admin);
app.use('/transport-finance', require('./routes/transportFinance'));   // การเงินขนส่ง (LG9)
app.use('/admin/transport-finance', require('./routes/transportFinance').admin);
app.use('/transport-network', require('./routes/rig'));   // หาง ตู้ และภาระคืน (LG7)
app.use('/admin/returns', require('./routes/rig').admin);
app.use('/transport-network', require('./routes/transportJobs'));
app.use('/transport-network', require('./routes/transportNetwork'));
// ตัวเลือกการจัดส่งของคำสั่งซื้อในตลาดสินค้า (grant_transport_network_p5.sql)
app.use('/order-delivery', require('./routes/orderDelivery'));
// Provincial Portal ระยะ 1 — ตัวแทนจังหวัด · ส่วนกลาง · หน้าเว็บจังหวัด (grant_provincial_agent_p1.sql)
const ceoCost = require('./routes/ceoCost');
app.use('/agent/cost', ceoCost.ceo);
app.use('/agent', require('./routes/provincialAgent'));
app.use('/agent', require('./routes/provincialPipeline')); // ระยะ 3: ทีม + Pipeline (grant_provincial_agent_p3.sql)
// ระยะ 4: ขอเปลี่ยนจังหวัดของสมาชิก + ประวัติ (grant_provincial_agent_p5.sql)
const regionChange = require('./routes/regionChange');
app.use('/region-change', regionChange.member);
app.use('/admin', regionChange.admin);
app.use('/listing-consent', regionChange.consent); // ระยะ 4 ส่วนที่ 2: ยินยอมแสดงชื่อบนหน้าเว็บจังหวัด (grant_provincial_agent_p6.sql)
// ระบบสมาชิกระดับประเทศ ช่วง 1: เลขสมาชิกเดียว เชื่อมบัญชี ความยินยอม (grant_national_member_m1.sql)
const membership = require('./routes/membership');
const provincialAdvisor = require('./routes/provincialAdvisor'); // ที่ปรึกษาธุรกิจจังหวัด ที่ CEO แต่งตั้ง (grant_provincial_advisor_ad1.sql)
const feedback=require('./routes/feedback');
app.use('/membership/feedback',feedback.publicRouter);
app.use('/membership/advisor', provincialAdvisor.member);
app.use('/agent', provincialAdvisor.agent);
app.use('/admin', provincialAdvisor.admin);
const provincialContract = require('./routes/provincialContract'); // สัญญาแต่งตั้งตัวแทนจังหวัด (grant_provincial_contract_ct1.sql)
app.use('/agent', provincialContract.agent);
const ceoBusiness = require('./routes/ceoBusiness'); // บริหารธุรกิจจังหวัดในพอร์ทัล CEO (grant_ceo_business_cb1.sql)
app.use('/agent', ceoBusiness.agent);
app.use('/admin/provincial/business', ceoBusiness.admin);
app.use('/agent', require('./routes/marketLanding')); // ศูนย์ลงสินค้า เช่น ตลาดไท (grant_market_landing_ld1.sql)
app.use('/admin', provincialContract.admin);
const ceoRecruit = require('./routes/ceoRecruit'); // คัดเลือก CEO จังหวัด (grant_ceo_recruitment_rc1.sql)
app.use('/ceo', ceoRecruit.applicant);
app.use('/admin/provincial', ceoRecruit.admin);
const accountDelete = require('./routes/accountDelete'); // ลบบัญชีผู้ใช้ (grant_account_delete_ad1.sql)
app.use('/membership/account-deletion', accountDelete.router);
app.use('/admin/account-deletions', accountDelete.admin);
app.use('/membership', membership.member);
app.use('/admin', membership.admin);
// ช่วง 3: ส่งต่อและติดตามสมาชิกใหม่ — พันธมิตรจังหวัดและคิวส่วนกลาง (grant_national_member_m3.sql)
app.use('/agent', require('./routes/memberFollowup').agent);
app.use('/agent', require('./routes/adminCommand').agent); // ช่วง 8: ขอไฟล์รายชื่อสมาชิก (ส่วนกลางอนุมัติ)
app.use('/admin', require('./routes/memberFollowup').admin);
app.use('/admin/campaigns', require('./routes/campaigns')); // ช่วง 5: ผลของลิงก์แนะนำทุกจังหวัด (grant_national_member_m5.sql)
app.use('/admin', require('./routes/adminProvincial'));
// คู่มือ 90 วันของพันธมิตรจังหวัด + ข้อสอบคู่มือ (grant_partner_playbook_pb1.sql)
const partnerPlaybook = require('./routes/partnerPlaybook');
app.use('/agent', partnerPlaybook.agent);
app.use('/admin', partnerPlaybook.admin);
// ช่วง 8: ศูนย์บัญชาการ ส่งออกรายชื่อแบบมีผู้อนุมัติ อายุข้อมูล ซ้อมกู้คืน และตรวจรับ (grant_national_member_m8.sql)
app.use('/admin', require('./routes/adminCommand').admin);
app.use('/public/provinces', require('./routes/publicProvince'));
// พอร์ทัลบริษัทประกันภัย ระยะ 1 (grant_insurance_i1.sql) — บริษัท /insurance · ผู้ยื่น (เกษตรกร/สหกรณ์) /insure · ทีมงาน /admin/insurance
app.use('/insurance', require('./routes/insurance'));
app.use('/insure', require('./routes/insure'));
const insuranceRouters = require('./routes/adminInsurance');
app.use('/admin', insuranceRouters.admin);
app.use('/public/insurance', insuranceRouters.pub);
// สเปค มาตรฐานสินค้า เงื่อนไขของผู้ซื้อ ประกอบตลาดประมูล (grant_market_terms.sql)
app.use('/market-terms', require('./routes/marketTerms'));
app.use('/coop/plot-ai', plotAiRouters.coop);
app.use('/admin/plot-ai', plotAiRouters.admin);
// dairydirectory.js — ทะเบียนตลาดน้ำนมดิบระดับประเทศ (grant_dairy_market_directory.sql).
// Also mounted before '/admin' and '/dairy' for the same reason as plotai.js.
app.use('/admin/dairy-directory', dairyDirectoryRouters.admin);
// coopLending.js — mounted before '/admin' for the same reason as plotai.js/dairydirectory.js.
app.use('/admin/coop-lending', coopLendingRouters.admin);
// โควตานำเข้านม × ปัญหานมล้น (db/grant_dairy_import_quota.sql) — ก่อน '/admin' และ '/dairy-gov'
app.use('/admin/dairy-import-quota', dairyImportQuota.admin);
app.use('/dairy-gov/import-quota', dairyImportQuota.gov);
app.use('/savings', coopLendingRouters.savings);
app.use('/coop-lending', coopLendingRouters.borrower);
app.use('/farmer-lending', coopLendingRouters.farmer);
app.use('/gov/coop-lending', coopLendingRouters.gov);
app.use('/dairy/market-directory', dairyDirectoryRouters.coop);
// coopcollection.js — M09 Collection & Quality station for cooperatives
// (identity.organization_role.role_type = 'Cooperative'). Mounted at its
// own '/coop' prefix rather than sharing '/buyer' — a cooperative's
// portal is conceptually distinct even though it reuses the same
// produce.delivery machinery under the hood (see the route file's own
// doc comment).
// cropTrace.js — ตรวจสอบย้อนกลับสายพืชผล (grant_crop_traceability.sql): '/coop/trace' ต้อง mount ก่อน '/coop'
// และหน้า QR สาธารณะ '/public/trace' (ไม่ต้องเข้าสู่ระบบ — แสดงเฉพาะข้อมูลที่ไม่ระบุตัวบุคคล)
const cropTraceRouters = require('./routes/cropTrace');
app.use('/coop/trace', cropTraceRouters.coop);
app.use('/public/trace', cropTraceRouters.pub);
app.use('/public/certificate', cropTraceRouters.cert);
app.use('/coop', coopCollectionRouter);
// government.js — Provincial/National government officer portal
// (identity.government_officer, see grant_staff_and_government_access.
// sql). A brand new subject type, so its own prefix rather than sharing
// '/admin' (Platform Ops) — a government officer is explicitly NOT
// Platform Ops, just as a Cooperative is not a private Buyer.
app.use('/gov', governmentRouter);
// oae.js — see require() above for why this is its own prefix even
// though it shares the government_officer subject type with '/gov'.
app.use('/oae', oaeRouter);
// storage.js — generic object storage upload/download (M01, see
// backend/db/grant_object_storage.sql). Its own prefix since it is
// subject-type agnostic and not owned by any one portal.
// Rice Procurement SDS R4: พนักงานผู้ดูแลคลังของระบบจัดซื้ออัปโหลดหลักฐานในนามองค์กร (lib/riceStaff.js)
app.use('/storage/upload', require('./lib/riceStaff').gate({ uploadOnly: true }));
app.use('/storage', storageRouter);
app.use('/procurement', procurementRouter);
app.use('/procurement', offlinePaymentRouter);
app.use('/procurement', groupBuyFulfillmentRouter);
app.use('/procurement', groupBuyShipmentRouter);
app.use('/procurement', groupBuyQualityRouter);
app.use('/procurement', groupBuyDisputeRouter);
// Rice Procurement SDS R4: บัญชีพนักงาน (rice.warehouse / rice.viewer) — ตรวจบทบาท+เส้นทาง แล้วทำงานในนามองค์กร
const freshPrices = require('./routes/freshPrices');
freshPrices.setup().catch(e=>console.error('[fresh-prices]',e.message));
app.get('/public/cassava-prices', freshPrices.board);
app.use('/ricetrade', require('./lib/riceStaff').gate());
app.use('/ricetrade/cassava-prices', freshPrices.router);
app.use('/ricetrade', ricetradeRouter);
// ระบบรวบรวมข้าว ระยะ 3: สินเชื่อเพื่อรับซื้อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่ง · การชำระเงิน (grant_rice_procurement_phase3.sql)
app.use('/ricetrade', require('./routes/ricefinance'));
// ระบบจัดซื้อสินค้าเกษตร F1: ทะเบียนสินค้า · โรงงานผู้ซื้อ · สินค้าพร้อมขาย · พยากรณ์ความต้องการ (grant_feed_procurement_f1.sql)
app.use('/ricetrade', require('./routes/ricecommodity'));
// F3: ผลตรวจคุณภาพรายเที่ยวตามข้อกำหนดของผู้ซื้อ · ข้อเสนอหักราคา · สินค้าถูกปฏิเสธ · สินค้าตามสถานะ (grant_feed_procurement_f3.sql)
app.use('/ricetrade', require('./routes/ricequality'));
// ปุ๋ย P2: เอกสารกำกับของผู้ขาย (ทะเบียนผลิตภัณฑ์ / ใบอนุญาต) — ผู้ขาย + ทีมงานตรวจ · ค้นย้อนกลับตามเลขล็อต (grant_fertilizer_procurement_p2.sql)
app.use('/ricetrade', require('./routes/ricecompliance'));
app.use('/admin', require('./routes/adminCompliance'));
// P3: สัญญาระยะยาว + สั่งซื้อเป็นงวด (grant_framework_agreement_p3.sql)
app.use('/ricetrade', require('./routes/ricefa'));
// F4: ข้อมูลราคาตลาด (สมาชิก KYB · ค่าสรุปจากแหล่ง ≥ 3) + ราคาอ้างอิง/Control Tower รายสินค้าสำหรับทีมงาน (grant_price_intelligence_f4.sql)
app.use('/ricetrade', require('./routes/riceprices'));
app.use('/admin', require('./routes/adminPrices'));
// L1: ระบบขนส่งกลาง — คำสั่งขนส่งจากใบสั่งซื้อ · ประกวดราคาค่าขนส่ง · เที่ยวรถ (grant_logistics_l1.sql)
app.use('/ricetrade', require('./routes/ricetransport'));
// ระบบขนส่งกลาง L2: ติดตามรถรายเที่ยว + คิวลงสินค้า (grant_logistics_l2.sql) · ลิงก์คนขับไม่ต้องเข้าสู่ระบบ (X-Trip-Token)
app.use('/ricetrade-driver', require('./routes/ricetracking').driver);
app.use('/ricetrade', require('./routes/ricetracking'));
// ระบบขนส่งกลาง L4: คะแนนผู้ขนส่ง (grant_logistics_l4.sql)
app.use('/ricetrade', require('./routes/ricescore'));
// Rice Procurement SDS R1: ศูนย์ต่อรองรายข้อเสนอ — เสนอ/โต้กลับ/ยอมรับ พร้อมประวัติ (grant_rice_negotiation_n1.sql)
app.use('/ricetrade', require('./routes/riceNegotiation'));
// Rice Procurement SDS R2: ใบสั่งซื้อหลัก (Master PO) · การแก้ไขแบบมีเวอร์ชัน · การจองสต็อกมีวันหมดอายุ (grant_rice_master_po_r2.sql)
app.use('/ricetrade', require('./routes/riceMasterPo'));
// Rice Procurement SDS R3: ใบสรุปยอดชำระ + ข้อตกลงค่าธรรมเนียมระบบจัดซื้อ (grant_rice_settlement_r3.sql)
app.use('/ricetrade', require('./routes/riceSettlement'));
app.use('/admin', require('./routes/riceSettlement').admin);
// Rice Procurement SDS R4: ทีมพนักงาน · ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ · ผู้ตรวจคุณภาพภายนอก · Quality Passport (grant_rice_roles_r4.sql)
app.use('/ricetrade', require('./routes/riceRoles'));
app.use('/admin', require('./routes/riceRoles').admin);
// Rice Procurement SDS R5 — KPI + รายงาน 10 ชุด + ส่งออก CSV/Excel (ไม่มี SQL ใหม่)
app.use('/ricetrade', require('./routes/riceReports'));
app.use('/admin', require('./routes/riceReports').admin);
// Rice Procurement SDS R7 — ธุรกรรมตัวอย่าง (DEMO) ข้าวหอมมะลิ 5,000 ตัน (grant_rice_demo_r7.sql)
app.use('/admin', require('./routes/riceDemo').admin);
app.use('/admin', require('./routes/adminCarriers'));
app.use('/procurement', groupBuyRouter);
app.use('/farmer360', farmer360Router);
app.use('/villagefund', villageFundRouter);
app.use('/coop-carbon', coopCarbonRouter);
app.use('/communityenterprise-carbon', communityEnterpriseCarbonRouter);
app.use('/villagefund-carbon', villageFundCarbonRouter);
app.use('/buyer-carbon', buyerCarbonRouter);
app.use('/mushroom', mushroomRouter);
app.use('/mushroom-member', mushroomMemberRouter);
app.use('/mushroom-partner', mushroomPartnerRouter);
app.use('/mushroom-iot', mushroomIotRouter);
// อุปกรณ์ GPS/อุณหภูมิบนรถขนส่ง (X-Device-Key) — routes/logisticsTracking.js
app.use('/logistics-iot', require('./routes/logisticsTracking').iot);
app.use('/dairy', dairyRouter);
app.use('/dairy-member', dairyMemberRouter);
app.use('/dairy-partner', dairyPartnerRouter);
app.use('/dairy-iot', dairyIotRouter);
app.use('/dairy-gov', dairyGovRouter);
app.use('/dairy-public', dairyPublicRouter);
// ระบบขนส่งรวม ช่วง 1 (LG1): ปฏิทินรถ/คนขับ เอกสาร ช่วงไม่ว่าง — ก่อน logisticsRouter
app.use('/logistics/return-offers', require('./routes/queueBill').carrier); // คิวเสนองานเที่ยวกลับให้เจ้าของรถ (grant_queue_return_mh3.sql)
app.use('/logistics/backhaul', require('./routes/backhaul'));   // งานเที่ยวกลับ (LG8)
app.use('/logistics', require('./routes/logisticsTeam'));
app.use('/logistics', require('./routes/transportBackup').carrier);
app.use('/logistics/queues', require('./routes/truckQueue').carrier);
app.use('/queue-owner', require('./routes/transportJoin').owner); // QR สมัครประจำคิว
app.use('/queue-owner/freight-asks', require('./routes/freightAsk').owner); // ขอราคาขนส่งจากแผนซื้อ (grant_market_sourcing_sp2.sql)
app.use('/queue-owner/site-links', ceoBusiness.owner); // CEO จังหวัดขอใช้คิวกับจุดลงสินค้า (grant_ceo_dispatch_cb2.sql)
app.use('/queue-owner', require('./routes/queueBill').owner); // ใบส่งของของลูกค้าที่คิวหามาเอง (grant_queue_bills_mh1.sql)
app.use('/bundler', require('./routes/stallBundle').owner); app.use('/bundle-work', require('./routes/stallBundle').guest); // ผู้รวบรวมของหลายแผง (lib/stallBundle.js)
app.use('/queue-track', require('./routes/queueBill').guest); // ลิงก์ผู้รับและคนขับ ไม่ต้องมีบัญชี
app.use('/queue-owner', require('./routes/queueParcel')); // ฝากส่งรายกล่อง (grant_market_queue_ship_qs1.sql)
app.use('/queue-owner', require('./routes/truckQueue').owner);
app.use('/logistics/routes', require('./routes/transportRoutes').carrier);
app.use('/route-owner', require('./routes/transportRoutes').owner);
app.use('/logistics/fleet', require('./routes/fleetCalendar'));
app.use('/logistics', logisticsRouter);
app.use('/aquaculture', aquacultureRouter);
app.use('/support', supportRouter);
app.use('/admin', adminRouter);
app.use('/machinery', machineryRouter);
app.use('/marketvenue', marketVenueRouter);
app.use('/fertilizermixing', fertilizerMixingRouter);
app.use('/organization', organizationRouter);
app.use('/inputsupplier', inputSupplierRouter);
app.use('/biomass', biomassRouter);
app.use('/biomassbuyer', biomassBuyerRouter);
// GET /about — public, no auth (see content.js's own doc comment).
app.use('/about', contentRouter);
app.use('/traffic', trafficRouter);

// Fallback 404
app.use((req, res) => {
  res.status(404).json({ error: 'not_found', path: req.path });
});

const fleetBooking = require('./lib/fleetBooking');
// Central error handler — keeps stack traces out of API responses.
// eslint-disable-next-line no-unused-vars
app.use(require('./routes/partnerApi').onError); // คู่ค้า API ตอบข้อผิดพลาดรูปแบบเดียวกันทุกกรณี
app.use((err, req, res, next) => {
  // ข้อผิดพลาดจากการตรวจข้อมูล (เช่น รูปไม่ถูกต้อง src/lib/media.js) — ตอบตามที่กำหนด ไม่ใช่ 500
  if (err && err.expose && err.status && err.status < 500) return res.status(err.status).json(err.expose);
  // ปฏิทินจองรถ/คนขับ (grant_logistics_core_lg1.sql): เวลาทับกับงานอื่น — ทุกเส้นทางที่แตะงานขนส่งตอบแบบเดียวกัน
  if (fleetBooking.isConflict(err)) return res.status(409).json(fleetBooking.conflictBody(err));
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'payload_too_large' });
  console.error('[http] unhandled error', err);
  const status = err.status || 500;
  // เฉพาะ token ธุรกรรมตัวอย่างที่เซิร์ฟเวอร์เซ็นเอง (ผู้ใช้ทั่วไปไม่เห็น)
  const detail = req.demoToken ? { detail: String(err.message || '').slice(0, 300), code: err.code || undefined } : {};
  res.status(status).json({ error: err.publicMessage || 'internal_error', ...detail });
});

// Retry sweep for dairy LINE notifications (no-op without LINE_CHANNEL_ACCESS_TOKEN).
require('./lib/dairyNotify').start();
// Surplus-milk case scan every 15 min (grant_dairy_surplus_cases.sql; skipped in NODE_ENV=test).
require('./lib/dairySurplus').start();
// Dairy gateway offline alerts every 60 s (grant_dairy_iot_gateway.sql; skipped in NODE_ENV=test).
require('./lib/dairyIot').start();
require('./lib/coopLending').start();
require('./lib/queueBill').start();
require('./lib/myShop').start();
require('./lib/queueNotice').run();
// ประมูลรวมออเดอร์: ปิดตลาดตรงเวลา + ปิดช่วงอนุมัติที่หมดเวลา ทุก 1 นาที (src/lib/groupBuyJobs.js; skipped in NODE_ENV=test)
require('./lib/groupBuyJobs').start();
// หยงดิจิทัล: ปิดรับข้อเสนอโรงสีตามเวลา + หมดเวลายืนยันของโรงสี ทุก 1 นาที (src/lib/riceSourcing.js; skipped in NODE_ENV=test)
require('./lib/riceSourcing').start();
require('./lib/riceMasterPo').start();
// เส้นทางประจำ: หมดเวลาตอบรับ/ถึงเวลาตัดรอบไม่มีงาน → คืนรถ ทุก 1 นาที (grant_logistics_route_lg3.sql)
require('./lib/routePlan').start();
// จัดสรรงานเรียกรถ: ข้อเสนอหมดเวลา → เลื่อนระดับ + แจ้งผู้ขนส่งทาง LINE/อีเมล ทุก 15 วินาที (grant_logistics_dispatch_lg4.sql)
require('./lib/dispatch').startJob();
require('./lib/pickupAreas').setup(require('./db/pool').pool)
  .catch(e => console.error('[pickup-areas] setup failed:', e.message));
require('./lib/localTariff').setup(require('./db/pool').pool)
  .catch(e => console.error('[local-tariff] setup failed:', e.message));
require('./lib/onDemand').startJob();
// คู่ค้าเชื่อมระบบ: ส่ง webhook ทุก 5 วินาที + ล้างประวัติเก่า (grant_logistics_partner_lg10.sql)
require('./lib/partnerApi').start();
require('./lib/feeSplit').start();
// Coop-lending early-warning / fraud-signal sweep every 6 h (grant_coop_lending_risk.sql; skipped in NODE_ENV=test).
require('./routes/coopRisk').start();
// AgroLink WorkOS: แจ้งเตือนตามเวลา (ทุกชั่วโมง) + อีเมลสรุปทุก 5 นาทีเมื่อตั้ง SMTP_HOST (grant_workos_phase2.sql)
require('./lib/workosNotify').start();
// อีเมลแจ้งเปิดตลาดประมูลถึงผู้ซื้อ + ผู้ขายทุกราย ทุก 1 นาทีเมื่อตั้ง SMTP_HOST (grant_market_open_schedule.sql · lib/marketNotify.js)
require('./lib/marketNotify').start();
// ตลาดหลายหมวด: คืนสต๊อกของคำสั่งซื้อที่หมดเวลา ทุก 1 นาที
require('./lib/marketSale').start();
// รอบส่งของ: ซิงก์งานรถที่ค้าง และเตือนรถที่ใกล้เวลาแล้วยังไม่พร้อม ทุก 1 นาที
require('./lib/marketRound').start();
require('./lib/marketTail').start();
require('./lib/marketPlan').start();
require('./lib/family').start();
require('./lib/marketTruck').start();
require('./lib/marketRfq').start();
require('./lib/marketSourcing').start();
require('./lib/buyerHelper').start();
require('./lib/healthyBasket').start();
require('./lib/ceoDispatch').start();
require('./lib/marketFuel').start();
require('./lib/productProof').start(); // เตือนหลักฐานใกล้หมดอายุ
require('./lib/sellerAI').start();
require('./lib/booking').start();
// อีเมลแจ้งพันธมิตรจังหวัดเมื่อมีสมาชิกใหม่ (จำนวนอย่างเดียว)
require('./lib/memberFollowup').start();
require('./lib/referral').start();
require('./lib/ceoRecruit').start();
require('./lib/multimodalWork').start(); // ขนส่งหลายรูปแบบ: สถานะรถเดิมและวันครบกำหนดตู้
require('./lib/ceoAppointment').start();
require('./routes/adminCommand').start();
// WorkOS Phase 3: เติมผล KPI อัตโนมัติจากแพลตฟอร์มทุก 6 ชม. + CEO Weekly Brief ทางอีเมลเช้าวันจันทร์ (grant_workos_phase3.sql)
require('./routes/workosPhase3').start();

// ไฟล์และรูป: เมื่อตั้ง S3_* (Cloudflare R2) แล้ว ย้ายไฟล์บนดิสก์เครื่องนี้ + รูป base64 เดิมในฐานข้อมูลขึ้น bucket (ทำครั้งเดียว ทีละเครื่อง)
if (process.env.NODE_ENV !== 'test' && require('./lib/storage').driverName() === 's3') {
  const { withServiceRole } = require('./db/pool');
  setTimeout(() => {
    require('./lib/jobs').runOnce('storage-migrate', async () => {
      await require('./lib/storage').migrateLocalFiles();
      await require('./lib/media').migrateLegacy(withServiceRole);
    });
  }, 10e3).unref();
}
// เลขบัตรประชาชน: ตรวจ migration แล้วแปลงค่าแฮชเดิมเป็น HMAC เมื่อมี NATIONAL_ID_PEPPER (src/lib/nationalId.js)
require('./lib/nationalId').init(require('./db/pool').withServiceRole)
  .catch((e) => console.error('[national-id] init failed:', e.message));
if (process.env.NODE_ENV === 'production') {
  const { methods } = require('./lib/authn');
  const m = methods();
  console.log(`[auth] login methods: phone_otp=${m.phone_otp} line=${m.line} legacy_claim=${m.legacy_claim_login}`);
}

require('./lib/workosGroups').setup(require('./db/pool').pool).catch(e=>console.error('[workos-groups]',e.message));
ceoCost.setup(require('./db/pool').pool).catch(e=>console.error('[cost simulation]',e.message));
feedback.setup(require('./db/pool').pool).catch(e=>console.error('[feedback]',e.message));
inspectionFeedback.setup(require('./db/pool').pool)
  .catch(e => console.error('[inspections] setup failed:', e.message));
require('./routes/districtMarket').setup(require('./db/pool').pool).catch(e=>console.error('[district-market]',e.message));
require('./routes/marketSeller').setupStalls(require('./db/pool').pool)
  .catch(e => console.error('[wholesale-stalls] setup failed:', e.message));
urgentSale.setup(require('./db/pool').pool)
  .catch(e => console.error('[urgent-sale] setup failed:', e.message));
require('./lib/ceoWebsite').setup(require('./db/pool').pool)
  .catch(e => console.error('[ceo-website] setup failed:', e.message));

// Keep fresh roots separate from chips, and whole beans separate from soybean meal. Preserve any existing catalog settings.
require('./db/pool').withServiceRole(async (client) => {
  const { rows } = await client.query("SELECT to_regclass('procurement.commodity') AS catalog");
  if (!rows[0].catalog) return;
  await client.query(
    `INSERT INTO procurement.commodity (code, name_th, name_en, domain, category, default_unit)
     VALUES ('PRODUCE-PALM-FFB','ปาล์มสด (ทะลายปาล์มน้ำมัน)','Oil palm fresh fruit bunches','other','other','kg'),
            ('PRODUCE-PALM-OIL','น้ำมันปาล์ม','Palm oil','other','other','kg'),
            ('PRODUCE-PALM-MEAL','กากปาล์ม','Palm meal','feed','by_product','kg'),
            ('PRODUCE-VEG','ผักสด','Fresh vegetables','other','other','kg'),
            ('PRODUCE-FRUIT','ผลไม้สด','Fresh fruit','other','other','kg'),
            ('PRODUCE-CANNED','ผักผลไม้กระป๋อง','Canned produce','other','other','kg'),
            ('PRODUCE-FROZEN','ผักผลไม้แช่แข็ง','Frozen produce','other','other','kg'),
            ('PRODUCE-PICKLED','ผักผลไม้หมักดอง','Fermented and pickled produce','other','other','kg'),
            ('PRODUCE-DRIED','ผักผลไม้อบแห้ง','Dried produce','other','other','kg'),
            ('CASSAVA-PULP', 'กากมันสำปะหลัง', 'Cassava pulp', 'feed', 'by_product', 'ton'),
            ('CASSAVA-STARCH', 'แป้งมันสำปะหลัง', 'Tapioca starch', 'other', 'other', 'ton'),
            ('CASSAVA-FRESH', 'มันสำปะหลังสด', 'Fresh cassava roots', 'other', 'other', 'ton'),
            ('EXPORT-BEANS', 'ถั่วชนิดต่าง ๆ', 'Beans and pulses', 'other', 'grain', 'ton'),
            ('EXPORT-MUNG', 'ถั่วเขียว', 'Mung beans', 'other', 'grain', 'ton'),
            ('EXPORT-RED-BEAN', 'ถั่วแดง', 'Red beans', 'other', 'grain', 'ton')
     ON CONFLICT (code) DO NOTHING`,
  );
}).catch(e => console.error('[procurement] catalog setup failed:', e.message));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`[server] AgroLink Farmer Portal API listening on port ${PORT}`);
});

module.exports = app;

