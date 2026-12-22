# ระบบขนส่งรวม AgroLink — เอกสารระบบ

รวม SDS 3 ฉบับ (Open Logistics v1.0 · Multi-Queue & Dedicated Route v2.0 · Heavy Transport v1.0) เป็นระบบเดียวบนทะเบียนรถและบัญชีสมาชิกเดิม แบ่งเป็น 10 ช่วง

| ช่วง | เรื่อง | สถานะ |
|---|---|---|
| 1 | ทะเบียนกลาง + ปฏิทินจอง | เสร็จ (DEPLOY.md รายการ 83) |
| 2–5 | คิวรถ · เส้นทางประจำ · จัดสรรงาน · รถสำรองและหลักฐาน | ยังไม่เริ่ม |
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
