# ระบบขนส่งรวม AgroLink — เอกสารระบบ

รวม SDS 3 ฉบับ (Open Logistics v1.0 · Multi-Queue & Dedicated Route v2.0 · Heavy Transport v1.0) เป็นระบบเดียวบนทะเบียนรถและบัญชีสมาชิกเดิม แบ่งเป็น 10 ช่วง

| ช่วง | เรื่อง | สถานะ |
|---|---|---|
| 1 | ทะเบียนกลาง + ปฏิทินจอง | เสร็จ (DEPLOY.md รายการ 83) |
| 2 | คิวรถหลายคิว + ทีมพนักงานบริษัทขนส่ง | เสร็จ (DEPLOY.md รายการ 84) |
| 3 | เส้นทางประจำ + จองกำลังรถล่วงหน้า | เสร็จ (DEPLOY.md รายการ 85) |
| 4–5 | จัดสรรงาน · รถสำรองและหลักฐาน | ยังไม่เริ่ม |
| 6–8 | หลายจุดส่ง/ศูนย์สหกรณ์ · หัวลาก หาง ตู้ · ข้ามแดนและงานกลับ | ยังไม่เริ่ม |
| 9–10 | การเงินรวม · เชื่อมคู่ค้า (`/api/v1/logistics`) | ยังไม่เริ่ม |

ข้อตกลง: ระบบเดียวบนเทคโนโลยีเดิม · เวลาชนกัน = ห้ามจอง · นำร่องคิวรถและเส้นทางประจำก่อน · จบช่วง 5 แล้วทำช่วง 6

## ช่วง 1

**ปฏิทินจองกลาง** `logistics.resource_booking` — รถหนึ่งคัน/คนขับหนึ่งคน รับได้หนึ่งงานต่อหนึ่งช่วงเวลา ฐานข้อมูลปฏิเสธช่วงที่ทับกันเอง (`EXCLUDE USING gist`)
trigger บนตารางงานเดิมจองและคืนเวลาให้ ทุกเส้นทางโค้ดจึงใช้กติกาเดียวกัน

| งาน | ตาราง | จองเมื่อ | ช่วงเวลาเมื่อผู้ขนส่งไม่ระบุ |
|---|---|---|---|
| เรียกรถ `transport_job` | procurement.transport_job | กำหนดรถ | เวลารับ + ขึ้นสินค้า + เวลาขับ + ลงสินค้า |
| จัดซื้อ `procurement_trip` | procurement.transport_trip | กำหนดรถ | 08:00–17:00 ของวันที่วิ่ง |
| ประมูลรวม `group_buy_trip` | procurement.shipment_trip | วางแผนเที่ยว | ก่อนออกรถ 1 ชม. ถึงหลังจุดส่งสุดท้าย 1 ชม. |
| สหกรณ์ `coop_shipment` | logistics.shipment | สร้างเที่ยวที่ระบุรถและเวลา หรือออกเดินทาง | 4 ชั่วโมง |
| ไม่ว่าง `fleet_block` | logistics.fleet_block | บันทึกซ่อม/ลา | ผู้ขนส่งระบุ |

- งานจบก่อนเวลา = คืนเวลาที่เหลือ · ยกเลิก = คืนทั้งช่วง
- รถคันเดียวกัน (ทะเบียน + จังหวัด) หรือคนขับคนเดียวกัน (เลขใบขับขี่ + ชื่อ) ที่อยู่หลายบริษัท ใช้ปฏิทินเดียวกัน อีกบริษัทเห็นเฉพาะว่าไม่ว่าง
- เที่ยวรถสหกรณ์: ใช้ปฏิทินของผู้ขนส่งเมื่อผู้ขนส่งผูกบัญชีไว้และทะเบียนตรงกัน · เที่ยวของสหกรณ์เดียวกัน รถคันเดียวกัน วันเดียวกัน ถือเป็นแผนเที่ยวเดียวกัน (ส่งหลายจุด)
- การตรวจเอกสารรถ/คนขับยังไม่บังคับ เปิดบังคับได้ในหน้าแอดมิน · รถหรือคนขับที่ถูกระงับรับงานไม่ได้เสมอ

**สถานะกลาง** (`logistics.v_transport_work`): open → awarded → assigned → loading → in_transit → delivered → completed · cancelled

### API

| เส้นทาง | ใช้ทำ |
|---|---|
| `GET /logistics/fleet/calendar?from&days` | ปฏิทินของผู้ขนส่ง + งานที่ต้องจัดการ |
| `GET /logistics/fleet/check?vehicle_id&driver_id&start&end` | ว่างไหม ติดงานไหน |
| `POST /logistics/fleet/works/:kind/:id/plan` | กำหนด/เลื่อนเวลา `{ plan_start_at, plan_end_at }` |
| `POST /logistics/fleet/blocks` · `/blocks/:id/cancel` | ช่วงไม่ว่าง |
| `GET/POST /logistics/fleet/documents` · `POST /:type/:id/submit` | เอกสารและส่งตรวจ |
| `GET /admin/transport-network/overview` | งานทุกระบบ |
| `GET /admin/transport-network/fleet` · `POST …/fleet/:type/:id/decision` | ตรวจ อนุมัติ ระงับ |
| `GET/PUT /admin/transport-network/settings` | ค่าตั้ง |

เวลาทับกันตอบ `409 { "error": "time_conflict", "conflicts": [...] }` ทุกเส้นทาง (รวม API จัดรถเดิม ซึ่งรับ `plan_start_at` / `plan_end_at` เพิ่ม)

ทดสอบ: `backend/test/fleetBooking.db.test.js` (เกณฑ์ O1 O2 O4 O14 และ T03 ส่วนรถกับคนขับ)

## ช่วง 2

**คิวรถ** `logistics.truck_queue` · **รถในคิว** `logistics.truck_queue_member` · **ประวัติ** `logistics.truck_queue_log`

- สถานะคิว: pending (รอทีมงาน) → active ⇄ paused → closed · rejected แก้แล้วส่งใหม่ได้ · คิวที่ทีมงานพัก เจ้าของเปิดเองไม่ได้
- สถานะรถในคิว: pending → active → suspended / left / removed · rejected
- สถานะที่ใช้จริง (`logistics.v_truck_queue_member.state`): เพิ่ม `unavailable` (ผู้ขนส่งปิดรับ · รถปิดใช้งาน · คิวพัก) และ `expired` (พ้นวันสิ้นสุด)
- `ready_now` = state active และไม่มีการจองในปฏิทินขณะนี้ — ช่วง 4 ใช้เลือกรถ
- ลำดับในคิว: รถสำรองอยู่หลัง → สิทธิ์ 1–9 (เจ้าของคิวตั้ง) → เวลาเข้าแถว (`accepting_since`) · ปิดแล้วเปิดใหม่ = ต่อท้าย
- รถคันจริงคันเดียวกัน (กุญแจกลางช่วง 1) อยู่ในคิวเดียวกันได้รายการเดียว แม้ขึ้นทะเบียนไว้สองบริษัท
- เจ้าของคิวเพิ่มรถของตนเองได้ทันที · รถของรายอื่นรออนุมัติ
- ระดับสิทธิ์ของคิว (ตามสัญญา/ทั่วไป) ทีมงานเป็นผู้ตั้ง

**บทบาทพนักงาน** (`lib/logisticsStaff.js` — เส้นทางนอกรายการ = 403 `staff_permission_denied`)

| บทบาท | ทำได้ |
|---|---|
| `logistics.fleet` ผู้จัดการรถ | ทะเบียนรถ/คนขับ ปฏิทิน เอกสาร จัดรถและสถานะงาน สมัคร/เปิด/ปิดรับงานในคิว |
| `logistics.queue` ผู้ดูแลคิว | อนุมัติรถ จัดลำดับ พัก/เปิดคิว |
| `logistics.viewer` ดูอย่างเดียว | อ่านข้อมูลรถ งาน และคิว |

บัญชีองค์กรเท่านั้น: รับงาน เสนอราคา การเงิน ค่าสมาชิก ทีม เปิดคิวใหม่และปิดคิวถาวร · บทบาทนี้ยังไม่ใช้กับพอร์ทัลระบบจัดซื้อ (`/ricetrade`)

### API

| เส้นทาง | ใช้ทำ |
|---|---|
| `GET /logistics/queues?province&q` · `GET /logistics/queues/mine` | หาคิว · รถของตนทุกคิว |
| `POST /logistics/queues/:id/apply` | สมัคร `{ vehicle_ids, driver_id?, contact_phone?, note? }` — ตอบผลรายคัน |
| `POST /logistics/queues/members/:mid/availability` | เปิด/ปิดคิวเดียว `{ accepting, until?, reason? }` |
| `POST /logistics/queues/vehicles/:vid/availability` | เปิด/ปิดทุกคิวของรถ |
| `POST /logistics/queues/members/:mid/leave` | ออกจากคิว |
| `GET/POST /queue-owner/queues` · `PUT /queue-owner/queues/:id` · `POST …/:id/pause\|resume\|close` | เจ้าของคิว |
| `GET /queue-owner/queues/:id/members?state&start&end` · `GET …/:id/log` | รถในคิว + ว่างในช่วงเวลา · ประวัติ |
| `POST /queue-owner/members/:mid/decision` · `PUT /queue-owner/members/:mid` | approve/reject/suspend/restore/remove · สิทธิ์และช่วงวันที่ |
| `/admin/truck-queues/*` | ชุดเดียวกับเจ้าของคิวทุกคิว + approve/reject/reopen + `GET /owners` |
| `GET /logistics/whoami` · `GET/POST /logistics/team` · `POST …/team/:id/role\|deactivate` | ทีมพนักงาน |

ทดสอบ: `backend/test/truckQueue.db.test.js` (เกณฑ์ O3 M1 M2 O14)

## ช่วง 3

`logistics.transport_route` → `route_schedule` → `route_round` (รอบรายวัน) · `route_truck` (รถประจำ) · `route_reservation` (จองรถเข้ารอบ) · `transport_route_log`

**กติกา**

- บทบาทรถ: primary (รถหลัก) → secondary (รถประจำเพิ่ม) → backup (รถสำรองของเส้นทาง) เรียงด้วย `rank`
- primary/secondary ประจำสองเส้นทางที่เวลาทับกันไม่ได้ — นับวัน เวลารับ ถึงเวลาถึง + เวลาลงสินค้า รวมข้ามคืน และช่วงวันที่ · ตรวจตอนสมัคร อนุมัติ แก้บทบาท และเพิ่มตาราง · backup ทับได้
- รอบเกิดจาก `logistics.ensure_route_rounds(from, to, route)` เมื่อเปิดดูหรือขอรถ (ไม่สร้างซ้ำ ไม่ย้อนหลัง) · รอบพิเศษเพิ่มเองได้ทุกเส้นทาง
- เวลาตัดรอบ = เวลารับสินค้า − `cutoff_minutes` · หลังตัดรอบขอรถเพิ่มไม่ได้
- ความจุ: จำนวนรถต่อรอบ · เที่ยวต่อวัน · น้ำหนักรวมต่อรอบ (บังคับ) · ปริมาตรและจำนวนจุดส่ง (แสดงและตรวจตอนตั้งเส้นทาง — บังคับกับงานจริงในช่วง 6)
- ราคาของเส้นทาง (ตามตารางราคา / ต่อเที่ยว / ต่อตัน) แสดงก่อนสมัครและก่อนตอบรับ และบันทึกไว้กับการจอง — ยังไม่เปลี่ยนราคางานเรียกรถ

**สถานะการจอง**: requested → reserved → confirmed / used · declined · expired (ไม่ตอบใน `respond_by`) · released (ถึง `release_at` = เวลาตัดรอบ ไม่มีงาน) · cancelled
ล็อกปฏิทินเฉพาะ reserved และ confirmed (`resource_booking.source_kind = 'route_reservation'`) · พัก/ปิดเส้นทาง เลิกตาราง ระงับรถ เปลี่ยนทะเบียน = ยกเลิกการจองที่ยังไม่วิ่ง

**ใช้รถที่จองไว้กับงานจริง**: ส่ง `use_reservation_id` ใน `POST /transport-network/carrier/jobs/:id/assign` หรือ `POST /ricetrade/transport/trips/:id/assign` (หนึ่งการจองต่อหนึ่งงาน — หลายออเดอร์ในเที่ยวเดียวทำในช่วง 6)

### API

| เส้นทาง | ใช้ทำ |
|---|---|
| `GET /logistics/routes?province&q` · `/mine` · `/schedule?from&days` | หาเส้นทาง · รถของตน · ตารางรอบล่วงหน้า + คำขอที่ต้องตอบ |
| `POST /logistics/routes/:id/apply` · `/trucks/:tid/leave` | สมัครรถประจำ `{ vehicle_ids, role, days?, offer_price? }` · ออก |
| `POST /logistics/routes/reservations/respond` · `/reservations/:id/cancel` | ตอบรับ/ไม่รับหลายรายการ `{ ids, accept, driver_id?, note? }` — ตอบผลรายรายการ · ยกเลิก |
| `GET/POST /route-owner/routes` · `PUT /routes/:id` · `POST /routes/:id/pause\|resume\|close` | ผู้ดูแลเส้นทาง |
| `POST /route-owner/routes/:id/schedules` · `/schedules/:sid/end` | ตารางเวลา |
| `GET /route-owner/routes/:id/trucks` · `POST /trucks/:tid/decision` · `PUT /trucks/:tid` | รถประจำ |
| `GET/POST /route-owner/routes/:id/rounds` · `PUT /rounds/:rid` · `POST /rounds/:rid/cancel` | รอบรถ |
| `GET /route-owner/rounds/:rid/candidates` · `POST /rounds/:rid/request` · `POST /routes/:id/request-upcoming` | เลือกรถเอง · ขอทุกรอบล่วงหน้าตามลำดับสิทธิ์ |
| `POST /route-owner/reservations/:id/confirm\|cancel` · `GET /routes/:id/log` | ยืนยันมีงาน/ยกเลิก · ประวัติ |
| `/admin/transport-routes/*` | ชุดเดียวกันทุกเส้นทาง + approve/reject/reopen + `GET /owners` |

ผู้ดูแลเส้นทางไม่เห็นรายละเอียดงานอื่นของผู้ขนส่ง (เห็นเฉพาะว่าง/ไม่ว่าง) · พนักงาน: ผู้จัดการรถตอบรับรอบได้ ผู้ดูแลคิวจัดการเส้นทางได้ยกเว้นเปิดใหม่/ปิดถาวร

ทดสอบ: `backend/test/transportRoutes.db.test.js` (เกณฑ์ M3 M4)
