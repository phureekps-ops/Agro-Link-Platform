# AgroLink Group Buy (รวมออเดอร์ประมูลร่วมของสหกรณ์) — สถาปัตยกรรม

**สถานะเอกสาร:** ฉบับที่ 2 — แก้ไข 2026-08-25: สร้างจริงแล้ว (DB migration `backend/db/grant_group_buy.sql`, backend `src/routes/groupbuy.js` + ส่วนต่อขยายใน `src/routes/admin.js`, frontend ใน `frontend/coop/dashboard.html`/`js/dashboard.js` และ `frontend/admin/group-buys.html`/`js/group-buys.js`) ตามการตัดสินใจ 3 ข้อที่ยืนยันกับผู้ใช้แล้ว (ดูข้อ 6 ที่อัปเดต): (1) สหกรณ์เปิดรอบเองได้อิสระ ไม่ต้องขออนุมัติก่อน (2) ทีมงาน AgroLink เป็นผู้เลือก/อนุมัติ "สหกรณ์หัวขบวน" เป็นรายรอบ ไม่ใช้กติกาอัตโนมัติ (3) ส่งของจุดเดียวที่สหกรณ์หัวขบวน สหกรณ์อื่นมารับต่อเองนอกระบบในรอบแรก ฉบับที่ 1 (ข้อเสนอก่อนตัดสินใจ) คือเนื้อหาด้านล่างนี้ที่ปรับปรุงแล้ว
**ผู้ร้องขอ:** ต่อยอดจากฟีเจอร์ "ประมูลซื้อแม่ปุ๋ยและปัจจัยการผลิตปริมาณมาก" ในพอร์ทัลสหกรณ์ — ปัจจุบันแต่ละสหกรณ์เปิดประมูล (e-Auction) แยกกันเอง เอกสารนี้เสนอวิธีให้ **หลายสหกรณ์รวมปริมาณความต้องการเข้าด้วยกันก่อน แล้วค่อยเปิดประมูลเป็นก้อนเดียว** เพื่อให้ได้อำนาจต่อรองราคาที่ดีกว่า

---

## 1. หลักการออกแบบ

1. **ต่อยอดของเดิม ไม่สร้างระบบประมูลใหม่.** ระบบ RFQ (`procurement.rfq`) และ e-Auction (`procurement.auction`/`auction_bid`) ที่มีอยู่แล้วทำหน้าที่ "แข่งราคาแบบปิด (sealed-bid) แล้วตัดสินผู้ชนะอัตโนมัติ" ได้ดีอยู่แล้ว — สิ่งที่ยังไม่มีคือ **ขั้นตอนก่อนหน้านั้น** คือการรวบรวมความต้องการจากหลายสหกรณ์ให้เป็นปริมาณเดียวก่อนแปลงเป็น RFQ/Auction ใบเดียว เอกสารนี้จึงเสนอเพิ่มเฉพาะ "ชั้นรวบรวมออเดอร์" ไว้หน้า RFQ/Auction เดิม ไม่แตะโค้ด/ตารางประมูลเดิมเลย
2. **Contract/PO/GRN/Invoice/Payment ยังเป็นความสัมพันธ์ผู้ซื้อ 1 ราย ↔ ผู้ขาย 1 ราย เหมือนเดิม.** schema ปัจจุบันของ `contract.contract` ผูกกับผู้ซื้อหนึ่งองค์กรเสมอ การให้ "กลุ่มสหกรณ์" เป็นผู้ซื้อร่วมโดยตรงจะต้องแก้ schema หลายจุดและกระทบของเดิมที่ทำงานอยู่แล้ว จึงเสนอให้ใช้วิธี **"สหกรณ์หัวขบวน" (Lead Cooperative)** เป็นผู้เซ็นสัญญา/รับของ/จ่ายเงินจริงในนามกลุ่มแทน แล้วค่อย "แบ่งต้นทุนคืน" ให้สหกรณ์ที่ร่วมรอบภายหลัง — สอดคล้องกับกลไก **Revenue Sharing** ที่มีอยู่แล้วในระบบ (ตอนนี้ใช้แบ่ง "รายได้" จากสหกรณ์คืนสมาชิกเกษตรกร) เพียงแต่ทิศทางกลับด้าน คือแบ่ง "ต้นทุน" จากสหกรณ์หัวขบวนคืนไปยังสหกรณ์ผู้ร่วมรอบ ใช้ตรรกะการคำนวณสัดส่วนแบบเดียวกัน
3. **Ledger เป็นจุดเดียวที่อนุญาตให้เงินเคลื่อนไหว** เหมือนกฎเดิมของทั้งระบบ — การเรียกเก็บเงินคืนจากสหกรณ์ผู้ร่วมรอบต้องผ่าน `ledger.transfer_funds()` เท่านั้น ไม่มีการปรับยอดตรงในตาราง
4. **"Manual today, real integration later"** — ประเด็นที่ยังไม่มีคำตอบชัดเจนเชิงธุรกิจ (ดูข้อ 6) จะระบุไว้ตรง ๆ ว่ายังต้องมนุษย์ตัดสินใจ/ประสานงานนอกระบบในรอบแรก ไม่เดาแทน

---

## 2. ภาพรวม Flow

```mermaid
flowchart TD
    A[สหกรณ์ A เปิดรอบ Group Buy\nระบุสินค้า + ปริมาณขั้นต่ำรวม + วันปิดรับ] --> B[ประกาศรอบให้สหกรณ์อื่นเห็น]
    B --> C[สหกรณ์ B, C, D... เข้าร่วม\nแจ้งปริมาณที่ต้องการ]
    C --> D{ถึงวันปิดรับ\nหรือยอดรวมถึงขั้นต่ำ}
    D -->|ยัง| C
    D -->|ปิดรอบ| E[ระบบเลือก \"สหกรณ์หัวขบวน\"\nและสร้าง RFQ+Auction รวม\nด้วยปริมาณ = ผลรวมทุกราย]
    E --> F[ซัพพลายเออร์แข่งราคา\ne-Auction เดิมไม่แก้ไข]
    F --> G[ปิดประมูล → สร้าง Contract/PO\nระหว่างสหกรณ์หัวขบวน กับ ผู้ชนะ]
    G --> H[รับของ/ตรวจรับ GRN\nออก Invoice จ่ายเงินผ่าน Ledger\nเหมือนดีลปกติทุกประการ]
    H --> I[ระบบคำนวณสัดส่วนต้นทุน\nตามปริมาณที่แต่ละสหกรณ์แจ้งไว้]
    I --> J[แต่ละสหกรณ์ผู้ร่วมรอบ\nโอนส่วนแบ่งต้นทุนให้สหกรณ์หัวขบวน\nผ่าน ledger.transfer_funds]
    J --> K[ปิดรอบ Group Buy\nพร้อมรายงานสรุปให้ทุกฝ่าย]
```

**หมายเหตุ:** ขั้น F–H คือเส้นทาง RFQ→Auction→Contract→PO→GRN→Invoice→Payment **เดิมของระบบทุกจุด ไม่มีการแก้ไขโค้ดส่วนนี้เลย** — group buy เป็นเพียง "ชั้นห่อ" ที่คำนวณปริมาณรวมและระบุสหกรณ์หัวขบวนให้ก่อนเข้าสู่เส้นทางเดิม

---

## 3. Schema ใหม่ที่เสนอ

ตารางใหม่ 2 ตาราง + ฟังก์ชัน 1 ตัว (ตั้งชื่อ schema `procurement.*` เดิมให้สอดคล้องกับ RFQ/Auction ที่อยู่ schema เดียวกัน):

### 3.1 `procurement.group_buy`
รอบรวมออเดอร์หนึ่งรอบ — ยังไม่ผูกกับ RFQ จนกว่าจะปิดรอบสำเร็จ

| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| `group_buy_id` | uuid PK | |
| `initiator_org_id` | uuid FK → `identity.organization` | สหกรณ์ที่เปิดรอบ (ไม่จำเป็นต้องเป็นหัวขบวนตอนปิดรอบเสมอไป — ดูข้อ 6.3) |
| `category` | text | ใช้ domain เดียวกับ `rfq.category` (`input_product` เป็นหลักสำหรับ use case นี้) |
| `product_description` | text | เช่น "ปุ๋ยยูเรีย 46-0-0" |
| `target_unit` | text | หน่วยนับ เช่น "กก." "ตัน" |
| `min_total_qty` | numeric | ปริมาณรวมขั้นต่ำก่อนจะแปลงเป็นประมูลได้ (nullable — ถ้าไม่ตั้งแปลว่าปิดตามเวลาอย่างเดียว) |
| `opens_at` / `closes_at` | timestamptz | ช่วงเวลารับสมัครเข้าร่วม |
| `status` | text | `collecting` → `converted` (สร้าง RFQ/Auction แล้ว) / `cancelled` (ไม่ถึงขั้นต่ำ) |
| `lead_org_id` | uuid FK, nullable | กำหนดค่าตอน "ปิดรอบ" เท่านั้น (ดูข้อ 6.3 ว่าใครเป็นคนเลือก) |
| `converted_rfq_id` | uuid FK → `procurement.rfq`, nullable | ลิงก์กลับไป RFQ/Auction ที่สร้างจากรอบนี้ |
| `created_at` | timestamptz | |

### 3.2 `procurement.group_buy_participant`
แต่ละแถวคือสหกรณ์หนึ่งรายที่เข้าร่วมหนึ่งรอบ

| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| `participant_id` | uuid PK | |
| `group_buy_id` | uuid FK | |
| `org_id` | uuid FK → `identity.organization` | ต้องเป็น org ที่ผ่าน KYB Verified เท่านั้น (เช็คแบบเดียวกับทุกจุดในระบบ) |
| `requested_qty` | numeric | ปริมาณที่แจ้งไว้ ณ ตอนเข้าร่วม |
| `status` | text | `joined` / `withdrawn` |
| `joined_at` / `withdrawn_at` | timestamptz | |
| UNIQUE (`group_buy_id`, `org_id`) | | หนึ่งสหกรณ์เข้าร่วมได้ 1 แถวต่อรอบ (แก้ไขปริมาณได้ด้วย UPDATE ไม่ใช่ INSERT ซ้ำ) |

### 3.3 `procurement.group_buy_settlement`
บันทึกผลการแบ่งต้นทุนคืน — เป็น audit trail แยกจากการโอนเงินจริงใน ledger (เหมือนที่ Revenue Sharing มีตารางบันทึกแยกจาก `ledger.journal_*` อยู่แล้ว)

| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| `settlement_id` | uuid PK | |
| `group_buy_id` | uuid FK | |
| `participant_org_id` | uuid FK | |
| `share_pct` | numeric | `requested_qty ÷ ยอดรวมทั้งรอบ` ณ ตอนปิดรับ |
| `allocated_amount` | numeric | `share_pct × invoice.total_amount` ของ invoice จริงที่หัวขบวนได้รับจากซัพพลายเออร์ |
| `transfer_id` | uuid FK → `ledger.journal_*` (ชื่อจริงตามที่ `ledger.transfer_funds()` คืนค่า) | อ้างอิงธุรกรรมจริงที่โอนแล้ว |
| `settled_at` | timestamptz | |

**ฟังก์ชันใหม่ 1 ตัว:** `procurement.settle_group_buy_costs(p_group_buy_id)` — อ่าน invoice ของ PO ที่เกิดจาก `converted_rfq_id`, คำนวณสัดส่วนจาก `group_buy_participant.requested_qty` (เฉพาะแถว `status='joined'`), เรียก `ledger.transfer_funds()` ให้แต่ละสหกรณ์โอนส่วนแบ่งไปยังสหกรณ์หัวขบวน, แล้ว INSERT ผลลัพธ์ลง `group_buy_settlement` — โครงสร้างฟังก์ชันนี้แทบจะ copy รูปแบบมาจากฟังก์ชัน revenue-share ที่มีอยู่แล้วในโมดูล B2B Commerce Engine (แค่กลับทิศทางเงิน)

---

## 4. API ที่เสนอ (ไฟล์ใหม่ `backend/src/routes/groupbuy.js` mount ที่ `/procurement/group-buys`)

| Endpoint | ใครเรียกได้ | ทำอะไร |
|---|---|---|
| `POST /procurement/group-buys` | สหกรณ์ที่ผ่าน KYB | เปิดรอบใหม่ (`category`, `product_description`, `target_unit`, `min_total_qty?`, `closes_at`) |
| `GET /procurement/group-buys?status=collecting` | ทุกสหกรณ์ | เรียกดูรอบที่เปิดรับอยู่ พร้อมยอดรวมปัจจุบัน |
| `GET /procurement/group-buys/:id` | ทุกสหกรณ์ | รายละเอียด + รายชื่อผู้ร่วม + progress bar (ยอดรวม/ขั้นต่ำ) |
| `POST /procurement/group-buys/:id/join` | สหกรณ์ | แจ้งปริมาณเข้าร่วม (`requested_qty`) — ต้องยัง `collecting` |
| `PATCH /procurement/group-buys/:id/join` | สหกรณ์ผู้ร่วม | แก้ไขปริมาณของตัวเองก่อนปิดรอบ |
| `POST /procurement/group-buys/:id/withdraw` | สหกรณ์ผู้ร่วม | ถอนตัวก่อนปิดรอบ |
| `POST /procurement/group-buys/:id/convert` | ตามข้อ 6.1/6.3 (ผู้ริเริ่มรอบ หรือ Admin) | ปิดรับ + เลือกหัวขบวน + สร้าง `rfq`+`auction` จริงด้วยปริมาณรวม (เรียกโค้ดเดิม ไม่เขียนใหม่) |
| `POST /procurement/group-buys/:id/settle` | หัวขบวน หลัง Invoice จ่ายแล้ว | เรียก `settle_group_buy_costs()` |

---

## 5. UI ที่เสนอ (เพิ่มใน `frontend/coop/dashboard.html` — แท็บใหม่ "รวมออเดอร์ประมูลร่วม")

- **เปิดรอบใหม่:** ฟอร์มเดียวกับการเปิด RFQ ปัจจุบัน + เพิ่มช่อง "ปริมาณขั้นต่ำรวม" และ "วันปิดรับสมัคร"
- **รอบที่เปิดอยู่ (ของทุกสหกรณ์):** การ์ดแสดง progress bar (`ยอดรวมตอนนี้ / ขั้นต่ำที่ตั้งไว้`) + ปุ่ม "เข้าร่วม" พร้อมช่องกรอกปริมาณ
- **รอบของฉัน:** รอบที่เปิดเองหรือเข้าร่วม พร้อมสถานะ และหลังปิดรอบแล้วแสดงผลประมูล + ส่วนแบ่งต้นทุนที่ต้องจ่าย/ได้รับคืน (ถ้าเป็นหัวขบวน)

---

## 6. ประเด็นที่ตัดสินใจแล้ว (ยืนยันกับผู้ใช้ 2026-08-25)

1. **ใครเปิดรอบได้:** ✅ สหกรณ์ทุกแห่งที่ผ่าน KYB เปิดรอบเองได้อิสระ ไม่ต้องขออนุมัติก่อน (`POST /procurement/group-buys` ใน `groupbuy.js`)
2. **เกณฑ์ปิดรอบ:** ปิดเมื่อถึง `closes_at` ที่ตั้งไว้ — ตรวจสอบ lazy ตอนเรียก join/convert เหมือนกลไก `closes_at` ของ e-Auction เดิม ไม่ใช้ cron แยก ทีมงาน AgroLink เห็น badge "พร้อมแปลงเป็นประมูลแล้ว" ในหน้าแอดมินเมื่อถึงเวลาหรือยอดรวมถึง `min_total_qty` แล้ว (ตัวเลือกไหนถึงก่อนก็แปลงได้)
3. **ใครเป็น "สหกรณ์หัวขบวน":** ✅ ทีมงาน AgroLink เลือก/อนุมัติเป็นรายรอบตอนกด "แปลงเป็นประมูล" ในหน้า `frontend/admin/group-buys.html` — เลือกได้เฉพาะสหกรณ์ที่มีสถานะ `joined` ในรอบนั้นเท่านั้น (บังคับด้วย `POST /admin/group-buys/:id/convert`)
4. **การส่งของจริง:** ✅ ส่งจุดเดียวที่สหกรณ์หัวขบวน สหกรณ์อื่นมารับต่อเองนอกระบบในรอบแรก (ไม่แตะ Logistics module)
5. **ความเสี่ยงผิดนัด:** ยังไม่มีมัดจำ/บทลงโทษในรอบแรกตามที่ตัดสินใจไว้ — ตกลงกันเองนอกระบบไปก่อน (ดูข้อ 7 ตาราง MVP ว่าเป็นรอบถัดไป)

---

## 7. ขอบเขตที่สร้างจริงในรอบแรก (MVP) เทียบกับรอบถัดไป

| งาน | รอบแรก (MVP) | รอบถัดไป |
|---|---|---|
| เปิดรอบ/เข้าร่วม/ถอนตัว/ดู progress | ✅ สร้างแล้ว | |
| แปลงเป็น RFQ+Auction เมื่อปิดรอบ | ✅ สร้างแล้ว (Admin กดแปลง ไม่ใช่อัตโนมัติเต็มรูปแบบ) | ปิดรอบอัตโนมัติเมื่อถึงเวลา/ยอดขั้นต่ำโดยไม่ต้องรอ Admin กด |
| แบ่งต้นทุนคืนหัวขบวนผ่าน Ledger | ✅ สร้างแล้ว (หัวขบวนกดเองหลัง Invoice จ่ายแล้ว) | |
| เลือกหัวขบวน | ✅ สร้างแล้ว — ทีมงาน AgroLink เลือกเป็นรายรอบ (ตามข้อ 6.3) | ให้สหกรณ์โหวตกันเองในรอบถัดไป ถ้าต้องการ |
| รองรับส่งของหลายจุด | ❌ (ส่งจุดเดียว นอกระบบกระจายเอง — ตามข้อ 6.4) | เชื่อม Logistics module |
| มัดจำ/บทลงโทษผิดนัด | ❌ (ตกลงกันเองนอกระบบ — ตามข้อ 6.5) | ผูกกับ Credit Score ที่ระบบมีแผนไว้แล้ว (ดู B2B_COMMERCE_ENGINE_ARCHITECTURE.md ข้อ 7 roadmap) |
| Admin อนุมัติก่อนเปิดรอบ | ❌ (เปิดได้อิสระ — ตามข้อ 6.1) | ถ้าต้องคุมคุณภาพเพิ่มในอนาคต |

---

## 8. ไฟล์ที่แตะจริง (สร้างเสร็จ 2026-08-25)

| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `backend/db/grant_group_buy.sql` (ใหม่) | สร้าง 4 ตาราง (`group_buy`, `group_buy_participant`, `group_buy_settlement_plan`, `group_buy_settlement_line`) + ฟังก์ชัน `create_group_buy_settlement_plan()` และ `distribute_group_buy_settlement()` + GRANT |
| `backend/src/routes/groupbuy.js` (ใหม่) | Endpoint ฝั่งสหกรณ์: เปิดรอบ/เข้าร่วม/ถอนตัว/ดูรายละเอียด/ดูของฉัน/ดูผลแบ่งต้นทุน/กดแบ่งต้นทุนคืน |
| `backend/src/routes/admin.js` | เพิ่ม `GET /admin/group-buys`, `GET /admin/group-buys/:id`, `POST /admin/group-buys/:id/convert` (platform-ops เท่านั้น) |
| `backend/src/server.js` | เพิ่ม `app.use('/procurement', groupBuyRouter)` (ใช้ prefix ร่วมกับ `procurementRouter` เดิม) |
| `frontend/coop/dashboard.html` + `frontend/coop/js/dashboard.js` | เพิ่มส่วน "🤝 รวมออเดอร์ประมูลร่วม (Group Buy)" ตามข้อ 5 |
| `frontend/admin/group-buys.html` + `frontend/admin/js/group-buys.js` (ใหม่) | หน้าแอดมินเลือกสหกรณ์หัวขบวน + กดแปลงเป็นประมูล |
| `frontend/admin/dashboard.html` | เพิ่มลิงก์เมนู "รวมออเดอร์ประมูลร่วม" |
| `coop-portal.html` | ปรับคำอธิบายหัวข้อ "ประมูลซื้อแม่ปุ๋ย" ให้กล่าวถึงการรวมออเดอร์นี้แล้ว |

---

## 9. บันทึกการจ่ายเงินนอกระบบ (เพิ่ม 2026-12-02)

บัญชี `vendor_settlement` ใน ledger ยังไม่มีเงินจริงเข้า (ระบบธนาคารจริงยังเป็น sandbox) → `procurement.pay_invoice()` และ
`distribute_group_buy_settlement()` ใช้กับรอบจริงไม่ได้ จึงเพิ่มโหมด "โอนจริงผ่านธนาคาร + หลักฐาน + ผู้รับเงินยืนยัน" โดยไม่แก้ฟังก์ชันเดิม

| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `backend/db/grant_offline_payment.sql` (ใหม่) | ตาราง `procurement.offline_payment` (ใบแจ้งหนี้ หรือ บรรทัดส่วนแบ่ง อย่างใดอย่างหนึ่ง · รอตรวจ/ยืนยันได้ครั้งละ 1 รายการ) · คอลัมน์ `invoice.payment_method`, `group_buy_settlement_plan.settlement_mode`, `group_buy_settlement_line.settled_via/paid_at` · ฟังก์ชัน `confirm_offline_payment()` (ปิดใบแจ้งหนี้/PO/สัญญา หรือบรรทัด/แผน ในธุรกรรมเดียว) และ `start_offline_group_buy_settlement()` |
| `backend/src/routes/offlinePayment.js` (ใหม่) | `POST /procurement/invoices/:id/offline-payments` (ผู้ออก PO) · `POST /procurement/group-buys/:id/settlement/lines/:lineId/offline-payments` (ผู้ร่วมรอบ) · `GET /procurement/offline-payments/mine` · `POST /procurement/offline-payments/:id/confirm` และ `/reject` (ผู้รับเงินเท่านั้น) · `GET /procurement/offline-payments/:id/evidence` |
| `backend/src/routes/groupbuy.js` | `POST /group-buys/:id/settle` รับ `{ mode: 'offline' \| 'ledger' }` · RAISE จากฟังก์ชัน → 409 `cannot_settle` (เดิม 500) · `GET /settlement` และ `/mine` แสดงโหมดและสถานะแจ้งโอน |
| `frontend/js/offline-payment.js` (ใหม่) | UI ร่วม: ฟอร์มแจ้งโอน, ปุ่มยืนยัน/ไม่พบยอดโอน, ตารางส่วนแบ่ง — ใช้ในแดชบอร์ดสหกรณ์ ผู้ขายปัจจัยการผลิต และผู้ซื้อ |
| `backend/test/groupBuyAuction.db.test.js` (ใหม่) | ทดสอบครบ flow รวมออเดอร์ → ประมูลแบบปิด → สัญญา/PO/GRN/ใบแจ้งหนี้ → จ่ายนอกระบบ → แบ่งต้นทุน (นอกระบบและ ledger) รวมการตรวจสิทธิ์ |

ข้อจำกัดที่ยังเหลือ: ระบบไม่ตรวจยอดกับธนาคารเอง (การยืนยันเป็นคำรับรองของผู้รับเงิน) · ยังไม่มีขั้นตอนแก้ข้อพิพาทเมื่อผู้รับไม่ยืนยัน (คุยกันนอกระบบ/ทีม AgroLink ช่วยดู)

---

## 10. ส่งถึงผู้ซื้อแต่ละราย + ประกาศล่วงหน้า + ผู้ขนส่ง (เพิ่ม 2026-12-02)

รอบที่แปลงหลัง `grant_group_buy_fulfillment.sql` ใช้ `award_mode = 'per_buyer'` (รอบเก่าเป็น `lead_settlement` ทำงานแบบข้อ 1–9 เดิม)

| ขั้น | ระบบทำอะไร |
|---|---|
| เข้าร่วมรอบ | บังคับที่อยู่จัดส่ง/จังหวัด/ผู้ติดต่อ/เบอร์ (`group_buy_participant`) · แก้ได้จนประมูลเริ่ม (`PUT /procurement/group-buys/:id/delivery`) |
| แปลงเป็นประมูล (แอดมิน) | `starts_at` ล่วงหน้าได้ ≤ 90 วัน · ทุกรายต้องมีที่อยู่ · ระหว่างรอเริ่ม เสนอราคา/ปิดประมูลไม่ได้ (`auction_not_started`) |
| ประกาศ | `GET /procurement/group-buy-auctions/:auctionId` — ผู้ซื้อทุกราย (ชื่อ ที่อยู่ จังหวัด ปริมาณ; ไม่แสดงเบอร์) + ข้อเสนอขนส่ง · ราคาเสนอ = ราคาส่งถึง · ต้องเสนอครบปริมาณรวม |
| ผู้ขนส่ง | `procurement.is_transport_member()` (ชั่วคราว: KYB + Logistics Verified) · เสนอค่าขนส่งต่อปลายทางครบทุกราย (`transport_offer(_line)`) · ผู้ขายเลือกไว้ (`transport_selection`) |
| ปิดประมูล | `procurement.split_group_buy_award()` (เรียกใน `closeAndAwardAuction`) — สัญญา/PO (รับทราบแล้ว)/ใบส่งสินค้า ต่อผู้ซื้อ · ข้อเสนอที่ผู้ชนะเลือกไว้ = `group_buy.committed_offer_id` |
| ขนส่ง | `POST /procurement/group-buys/:id/transport-booking` (เลือกใบส่งสินค้าได้) · ผู้ขนส่งที่ตกลงไว้ต้อง ≥ 80% ของปริมาณก่อน ส่วนที่เหลือ `POST /delivery-notes/:id/dispatch {transport_note}` (รถเที่ยวเปล่า/ส่งเอง) · ค่าธรรมเนียมแพลตฟอร์ม 5% บันทึกในงาน |
| รับของ/จ่าย | GRN → ใบส่งสินค้า "ส่งถึงแล้ว" (trigger) · ผู้ขายออกใบแจ้งหนี้รายผู้ซื้อ · ผู้ซื้อจ่ายเอง (ledger หรือแจ้งโอนนอกระบบ ข้อ 9) |

ยังไม่ทำ: ระบบค่าสมาชิกผู้ขนส่งจริง · ตัดค่าธรรมเนียม 5% อัตโนมัติ · แจ้งเตือนผู้ขนส่งทางอีเมล/LINE · เชื่อมกระดานรถเที่ยวเปล่าเข้ากับใบส่งสินค้าโดยตรง

---

## 11. ราคาส่งถึงรายปลายทาง + อนุมัติรายผู้ซื้อ + ยืนยันแผนกลุ่ม (ระยะ 1 ส่วน A, 2026-12-04)

`backend/db/grant_group_buy_approval.sql` — `auction_bid_destination` (ราคาส่งถึงต่อผู้ซื้อ; bid_price = ต้นทุนรวม ÷ ปริมาณรวม) ·
`group_buy_award` + `group_buy_award_line` (ข้อเสนอผลการจัดซื้อ) · `split_group_buy_award()` เปลี่ยนเป็นสร้างข้อเสนอรออนุมัติ ·
`refresh_group_buy_award()` (หมดเวลา → expired; ครบ → ready / seller_reconfirm / cancelled) · `seller_decide_group_buy_award()` ·
`confirm_group_buy_award()` (หัวขบวน → ออกสัญญา/PO/ใบส่งสินค้ารายผู้ซื้อที่อนุมัติ) ·
API ใน `routes/groupBuyFulfillment.js`: `GET /group-buys/:id/award`, `POST …/award/decision`, `…/award/seller-decision`, `…/award/confirm`, `GET /group-buy-awards/mine` ·
ราคารายปลายทางใน `POST /procurement/auctions/:id/bids` (`destination_prices`, `lib/groupBuyBids.js`)

## 12. จุดรับของของสหกรณ์ + คลังสเปกกลาง (ระยะ 1 ส่วน B, 2026-12-04)

`backend/db/grant_collective_master_data.sql` —
`receiving_point` (โปรไฟล์จุดรับของต่อสหกรณ์: วัน/เวลารับของ, `max_vehicle` pickup/6w/10w/trailer/any, `max_gross_tons`, เครื่องชั่ง, รถยก,
ลงของต่อวัน, ผู้ติดต่อ · จุดหลัก 1 จุดต่อสหกรณ์) ·
`group_buy_participant.receiving_point_id` + `receiving_snapshot` (สำเนาเงื่อนไข ณ วันที่เข้าร่วม/แก้ที่อยู่ของรอบ —
ผู้ขาย/ผู้ขนส่งจึงเสนอราคาตามที่ประกาศจริง) · trigger `delivery_note_copy_receiving` คัดลอกสำเนาลงใบส่งสินค้า ·
`product_spec` (รหัส + เวอร์ชัน, draft → active → retired, active ได้ 1 เวอร์ชันต่อรหัส, trigger `product_spec_guard` ห้ามแก้เนื้อหาเวอร์ชันที่ไม่ใช่ร่าง) ·
`group_buy.spec_id`

API: สหกรณ์ `GET/POST /procurement/receiving-points`, `PUT …/:id`, `POST …/:id/deactivate` (groupbuy.js) ·
เข้าร่วม/แก้ที่อยู่ส่ง `receiving_point_id` แทนที่อยู่ได้ · เปิดรอบส่ง `spec_id` (ต้องเปิดใช้และหมวดหมู่ตรงกัน) ·
ทุกองค์กร `GET /procurement/product-specs`, `GET /procurement/product-specs/:id` (ไม่รวมร่าง) ·
แอดมิน `GET/POST /admin/product-specs`, `PUT …/:id`, `POST …/:id/new-version | activate | retire` ·
แปลงรอบ `spec_id` (เปลี่ยนได้เฉพาะสเปกที่เปิดใช้; สเปกเดิมของรอบที่ถูกเลิกใช้ภายหลังยังใช้ต่อได้) · RFQ description ระบุรหัสสเปก ·
ประกาศ/ใบส่งสินค้า/งานขนส่ง ส่ง `spec` และ `receiving_snapshot` ไปแสดง

ยังไม่ทำ (ส่วน C): ตรวจประเภทรถของผู้ขนส่งกับข้อจำกัดจุดรับของอัตโนมัติ (ตอนนี้แสดงให้เห็นเท่านั้น) · ทะเบียนรถ/คนขับ · แผนการส่ง

### 12.1 ปิดตลาดตามเวลาเท่านั้น (2026-12-04)

สหกรณ์หัวขบวนกด `POST /procurement/auctions/:id/close` ก่อน `closes_at` ไม่ได้ → 409 `group_buy_auction_closes_on_schedule`
(ผู้ขายทุกรายต้องได้เวลาเสนอราคาเท่ากันตามที่ประกาศ) · หมดเวลาแล้วระบบปิดและตัดสินผู้ชนะเอง (lazy, ไม่มี cron) ผ่าน
`settleExpiredGroupBuyAuctions()` ใน `routes/procurement.js` ซึ่งเรียกเมื่อผู้เกี่ยวข้องเปิด `GET /procurement/group-buys/mine` (สหกรณ์),
`GET /procurement/group-buy-awards/mine` (ผู้ขายที่เสนอราคา), ใบแจ้งต้นทุน และประกาศ — นอกเหนือจากการ settle เดิมใน `/procurement/auctions*`
· ช่วงอนุมัติของผู้ซื้อเริ่มนับเมื่อระบบปิดตลาด (คือเมื่อมีผู้เปิดหน้าครั้งแรกหลังหมดเวลา)

## 13. งานตั้งเวลา + รถ/คนขับ + แผนเที่ยวรถ + สถานะการส่งมอบ (ระยะ 1 ส่วน C, 2026-12-04)

**งานตั้งเวลา** `src/lib/groupBuyJobs.js` (`group-buy-auction-close`, ทุก 60 วินาที ผ่าน `src/lib/jobs.js` + advisory lock, บริบท 'platform'):
`settleExpiredGroupBuyAuctions(client, null)` ปิดตลาดที่หมดเวลา (ทีละรอบในธุรกรรมของตัวเอง `FOR UPDATE SKIP LOCKED` — ไม่ตัดสินซ้อนกับการปิดแบบ lazy)
+ `refresh_group_buy_award()` ของใบแจ้งต้นทุนที่เลย `approval_deadline`

`backend/db/grant_group_buy_shipment.sql` — `logistics.carrier_vehicle` เพิ่ม `wheel_class` (pickup/6w/10w/trailer), `gvw_tons`, `plate_province`,
`insurance_expires_on` · `logistics.carrier_driver` · `procurement.shipment_trip` (ภายใต้ `transport_booking`; สำเนารถ/คนขับ ณ วันวางแผน; `warnings`)
· `procurement.shipment_stop` (ใบส่งสินค้า ปริมาณ เวลาถึง สถานะ ผู้รับ ปริมาณส่งจริง) · ใบส่งสินค้าเพิ่ม `dispatch_vehicle_plate/driver_name/driver_phone/eta`

API: `/logistics/vehicles` (+PUT) และ `/logistics/drivers` (logistics.js) · `routes/groupBuyShipment.js`:
`POST /procurement/transport/bookings/:id/trips` (`dry_run` = ตรวจอย่างเดียว), `POST /procurement/shipment-trips/:id/status`
(planned → loading → in_transit | cancelled), `POST /procurement/shipment-stops/:id/status` (arrived | delivered | failed)
· ตรวจใน `lib/groupBuyShipment.js checkTrip()` เทียบ `receiving_snapshot` ของใบส่งสินค้า (เวลาไทย UTC+7)
· ออกเดินทาง → ใบส่งสินค้า dispatched + งานขนส่ง in_transit · ทุกจุดจบ → เที่ยว completed · ส่งมอบครบทุกใบ → งานขนส่ง delivered
· `GET /procurement/transport/bookings` แนบ `trips` · `GET /procurement/delivery-notes/mine` แนบ `shipments`
· งานที่มีเที่ยวรถแล้วเปลี่ยนสถานะ in_transit/delivered ที่ระดับงานไม่ได้ (`booking_managed_by_trips`)

ยังไม่ทำ: ผูก GPS/ตำแหน่งรถ (`logistics.position` ของระบบติดตามเดิม) กับเที่ยวรถประมูลรวมออเดอร์ · แจ้งเตือน LINE/อีเมลเมื่อรถออก/ถึง


## 14. ตลาดข้าวสารส่งออก — หยงดิจิทัล H1–H2 (2026-12-04)

แยกจากประมูลรวมออเดอร์ (ทิศทางกลับกัน: ผู้ซื้อรายเดียว ผู้ขายหลายราย) แต่ใช้ `procurement.receiving_point`, `procurement.product_spec`,
`procurement.is_transport_member()` และสัญญา/ใบสั่งซื้อเดิม

ข้อตัดสินใจ (ยืนยันกับผู้ใช้ 2026-12-04): AgroLink ไม่ได้เป็นหยง — หยงตัวจริงใช้ระบบ · ระบบจัดสรรแล้วผู้ส่งออกปรับได้ ·
โรงสีเสนอราคาหน้าโรงสี ผู้ขนส่งเสนอค่าขนส่งต่อต้นทาง · ค่านายหน้าหยงเก็บจากโรงสี (ผู้ส่งออกไม่เห็น) · ชำระเงินนอกระบบในระยะนำร่อง ·
รายได้ AgroLink = ค่าสมาชิกจากหยง · ตัวอย่างข้าวบังคับก่อนจัดสรร + ตรวจคุณภาพด้วย AI ทั้งที่โรงสีและจุดรับข้าวของผู้ส่งออก = **H3** (รอตรวจ API/ราคา/ความแม่นยำของผู้ให้บริการ)

`backend/db/grant_rice_sourcing.sql` — บทบาท `RiceBroker` · `procurement.broker_membership` (ค่าสมาชิก ชำระถึง สถานะ)
· `procurement.sourcing_round` (pending_exporter → open → allocating → awaiting_mills → completed | cancelled)
· `sourcing_offer` (ex_mill | delivered, ปริมาณสูงสุด/ขั้นต่ำ, ต้นทาง) · `sourcing_transport_quote` (ต่อข้อเสนอโรงสี)
· `sourcing_allocation` (proposed → pending_mill → accepted | declined | expired; source auto/manual/backfill; ต้นทุนถึงโกดัง)
· `issue_sourcing_documents(round_id)` สัญญา `forward_purchase` + PO (acknowledged) รายโรงสีที่ยืนยัน

`src/lib/riceSourcing.js` — `allocate()` เรียงตามต้นทุนถึงโกดัง (ราคา + ค่าขนส่งต่ำสุด; ราคาส่งถึงไม่บวก; ไม่มีค่าขนส่ง = ข้าม)
เคารพขั้นต่ำต่อโรงสี/ต่อล็อต สัดส่วนสูงสุด และจำนวนโรงสีสูงสุด · `checkManual()` ตรวจการปรับของผู้ส่งออก · `sweep()` ปิดรอบที่หมดเวลา
และหมดเวลายืนยันของโรงสี → เลื่อนรายถัดไป → ออกเอกสาร (งาน `rice-sourcing` ทุก 60 วินาที + lazy ตอนเปิดหน้า)

API `routes/ricetrade.js` (mount `/ricetrade`): `/me` · หยง `POST /rounds`, `/rounds/:id/cancel`, `/exporters` · ผู้ส่งออก
`/rounds/:id/accept|decline`, `PUT /rounds/:id/allocation`, `/allocation/auto`, `/allocation/confirm`, `/receiving-points` · โรงสี `/market`,
`PUT /rounds/:id/offer`, `/offer/withdraw`, `/allocations/mine`, `/allocations/:id/decision` · ผู้ขนส่ง `/transport/rounds`,
`PUT /offers/:id/transport-quote`, `/transport-quote/withdraw` · แอดมิน `/admin/rice-brokers`, `/admin/rice-brokers/:orgId/membership`, `/admin/rice-rounds`

**รอบเพิ่ม** (ตัดสินใจ 2026-12-04: ผู้ส่งออกเปิดรอบเพิ่มได้) `POST /ricetrade/rounds/:id/follow-up` — จากรอบ completed ที่ยืนยันไม่ครบ
หรือ cancelled หลังผู้ส่งออกยืนยันผลจัดสรร (ไม่มีโรงสียืนยัน) · ปริมาณ ≤ ส่วนที่ขาด · คัดลอกหยง/สเปก/ค่านายหน้า/บรรจุ/การชำระ/เกณฑ์หักราคา/
ขั้นต่ำ (ไม่เกินปริมาณใหม่) · ปรับช่วงส่งมอบ เรือ จุดรับข้าว ระยะเวลา เวลาให้โรงสียืนยัน · สถานะ open ทันที · `parent_round_id`, `opened_by='exporter'`
· unique index ให้มีรอบเพิ่มที่ไม่ถูกยกเลิกได้ 1 รอบต่อรอบแม่ · หยงหมดสมาชิกภาพ = เปิดไม่ได้ (`broker_membership_inactive_for_exporter`)
· `/rounds/mine` และ `/rounds/:id` (หยง/ผู้ส่งออก) แนบ `accepted_qty`, `shortfall`, `follow_up_round_no`, `can_follow_up`

ราคาโรงสีปิด (เห็นแค่ชื่อ/จังหวัด) จนปิดรับ · โรงสีและผู้ขนส่งไม่เห็นชื่อผู้ส่งออกจนได้รับจัดสรร · Frontend `frontend/ricetrade/`
(ส่งต่อเซสชันจากพอร์ทัลผู้รับซื้อ/โลจิสติกส์) · ทดสอบ `test/riceSourcing.test.js`, `test/riceSourcing.db.test.js`

ยังไม่ทำ: H3 ตัวอย่างข้าว + ตรวจคุณภาพด้วย AI สองฝั่งและเทียบผล · H4 แบ่งงวดตามตารางเรือ + ใบส่งสินค้า/เที่ยวรถของรอบข้าว · แจ้งเตือน LINE/อีเมล

## 15. ค่าธรรมเนียมการขายจากผู้ขาย (ข้อตัดสินใจที่ 7, 2026-12-04)

ตัดสินแล้ว: ผู้ขายจ่ายหลังได้รับเงิน ไม่เปิดเผยต่อผู้ซื้อ · อัตรากำหนดได้ในระบบ: ค่าเริ่มต้น + รายหมวดสินค้า + รายรอบ · ล็อกกับรอบตอนเริ่มประมูล
· ค่าเริ่มต้นตั้งจากผลประหยัดของรอบนำร่อง (เริ่มที่ 0%)

`backend/db/grant_seller_fee.sql` — `procurement.seller_fee_rate` (scope `default` | `category:<หมวด>`, 0–20%) · `seller_fee_config`
(วิธีชำระ, จำนวนวันที่ต้องชำระ) · `group_buy.seller_fee_percent/source/locked_at` + trigger ห้ามแก้หลังล็อก ·
`resolve_seller_fee(category, round_percent)` (รายรอบ > รายหมวด > ค่าเริ่มต้น) · `seller_fee_charge` (due → reported → paid | waived;
reported → due เมื่อทีมงานไม่พบยอด) · trigger `invoice_paid_seller_fee` บน `procurement.invoice` เมื่อสถานะเป็น paid (ทั้งโอนนอกระบบและ ledger)
หา group buy จาก PO ด้วย `group_buy_of_po()` (ใบส่งสินค้ารายผู้ซื้อ หรือ rfq.contract_id ของรอบแบบหัวขบวนรับรวม) · ยอด = ยอดใบแจ้งหนี้ × อัตราที่ล็อก

API: แอดมิน `/admin/seller-fees/settings`, `PUT /admin/seller-fees/rates/:scope`, `PUT /admin/seller-fees/config`, `/admin/seller-fees/charges`,
`/charges/:id/confirm|reject|waive` · `POST /admin/group-buys/:id/convert` รับ `seller_fee_percent` (เว้นว่าง = ไม่กำหนดรายรอบ) แล้วล็อก ·
ผู้ขาย `GET /procurement/seller-fees/mine`, `POST /procurement/seller-fees/:id/report` · `GET /procurement/group-buy-auctions/:id` แนบ
`seller_fee_percent` เฉพาะผู้ที่ไม่ใช่ผู้ซื้อ/หัวขบวนของรอบ · `GET /procurement/group-buys/:id/award` แนบเฉพาะผู้ขาย ·
`GET /procurement/group-buys/:id` (สหกรณ์) ตัดฟิลด์ค่าธรรมเนียมออก · ทดสอบ `test/sellerFee.db.test.js`

## 16. ระยะ 2 ส่วน A — ตรวจรับคุณภาพ + ปรับราคาตามสูตร (2026-12-05)

ไม่กำหนดเวลา (ตัดสินใจ 2026-12-04) — พัฒนาต่อเนื่องทีละส่วน · ส่วน A = ข้อมูลที่ข้อโต้แย้ง/การปรับราคาต้องใช้

`backend/db/grant_group_buy_quality.sql` — `product_spec.price_adjustment` (class_b_max_percent, class_c_max_percent, weight_tolerance_percent,
seller_response_hours) + `parameters[].deduct_percent / reject_deviation` · guard ห้ามแก้สูตรของสเปกที่เปิดใช้ ·
`delivery_weighing` (origin = ผู้ขาย, destination = ผู้ซื้อ; แก้ = เพิ่มรายการใหม่ `supersedes_id`) · `quality_sample` (เลขซีลไม่ซ้ำต่อใบ, อีกฝ่ายรับทราบ)
· `quality_result` (buyer | seller | lab; ประเมิน Class ตอนบันทึก) · `quality_settlement` ต่อใบส่งสินค้า (awaiting_seller | negotiation | accepted;
accepted_how auto | seller | deemed | buyer_waived; ยอมรับแล้ว trigger ห้ามแก้/ลบ)

`src/lib/groupBuyQuality.js` — `evaluate()` (ต่อคุณสมบัติ: ส่วนต่างนอกเกณฑ์ × หัก %; เกิน reject_deviation หรือไม่มีสูตร = D) ·
`payableQuantity()` (ขาดไม่เกินเกณฑ์ = ตามต้นทาง, เกิน = ตามปลายทาง, ไม่เกินใบสั่งซื้อ) · `propose()`

API `routes/groupBuyQuality.js` (mount `/procurement`): `GET /delivery-notes/:id/quality` · `POST /delivery-notes/:id/weighings|samples|quality-results|quality-decision`
(accept | dispute | waive) · `POST /quality-samples/:id/acknowledge` · ข้อเสนอคำนวณใหม่เมื่อผู้ซื้อบันทึกน้ำหนักปลายทาง/ผลตรวจ (ใช้ผลล่าสุดที่ผู้ซื้อบันทึก)
· `settleDeemed()` ในงาน `group-buy-auction-close` · `POST /procurement/invoices` ใช้ `adjusted_amount` และต้องตรวจรับก่อนถ้าสเปกมีสูตร
· `/delivery-notes/mine` แนบ quality_status/class/amount · ทดสอบ `test/groupBuyQuality.test.js`, `test/groupBuyQuality.db.test.js`


## 17. ระยะ 2 ส่วน B — ข้อโต้แย้ง · แล็บอิสระ · คืนสินค้า · ชี้ขาด · เคลม · คะแนนความเป็นธรรม (2026-12-05)

`backend/db/grant_group_buy_dispute.sql` — `quality_dispute` (1 ต่อใบส่งสินค้า; open → lab_pending | escalated → resolved; due_at = +30 วัน;
resolution negotiated | lab | returned | seller_accepted | buyer_waived | admin_decision) · `quality_dispute_event` (ไทม์ไลน์: message,
price_proposal, return_proposal, lab_proposal, response, escalate, lab_result, admin_decision, resolved; proposal_status open → accepted |
rejected | superseded) · `quality_settlement.return_quantity` + accepted_how เพิ่ม negotiated | lab_binding | returned | admin_decision ·
`quality_claim` (open → accepted | partially_accepted | rejected → escalated → decided → closed; respond_due_at +7 วัน; 1 รายการที่ยังเปิดต่อใบ)

`src/lib/groupBuyDispute.js` — `ensureDispute` (เรียกเมื่อผลการตรวจรับเป็น negotiation) · `applyOutcome` (ราคา ≤ ราคาใบสั่งซื้อ, ปริมาณ+คืน ≤ ที่สั่ง)
· `resolveDispute` · `escalateOverdue` (งาน `group-buy-auction-close`) · `fairness()` คำนวณจากข้อมูลจริง ไม่มีตาราง

API `routes/groupBuyDispute.js` (ธุรกรรมเดียวต่อคำขอ): `POST /delivery-notes/:id/dispute/events`, `/dispute-events/:id/respond`,
`/delivery-notes/:id/dispute/escalate`, `/delivery-notes/:id/claims`, `/quality-claims/:id/respond|escalate|close`, `GET /fairness?org_ids=`
· `POST /delivery-notes/:id/quality-results` { agreed_lab: true } = ผลแล็บอิสระผูกพัน (ระหว่าง lab_pending ผลของผู้ซื้อเองไม่เปลี่ยนข้อเสนอ)
· แอดมิน `/admin/quality-disputes` (+`/:id/decide`), `/admin/quality-claims` (+`/:id/decide`), `/admin/fairness`
· `GET /delivery-notes/:id/quality` แนบ dispute + claims + counterpart_fairness · ประกาศแนบคะแนนผู้ซื้อ (ผู้ขายเห็น) · ใบแจ้งต้นทุนแนบ seller_fairness
· ทดสอบ `test/groupBuyDispute.db.test.js`

ส่วนถัดไป (ส่วน C): ราคา Mode A (ราคากลาง + ค่าขนส่งแยก) · หักค่าธรรมเนียมอัตโนมัติ · ค่าสมาชิกผู้ขนส่ง — ทำแล้ว ดูข้อ 18

## 18. ระยะ 2 ส่วน C — ราคา Mode A · หักค่าธรรมเนียมอัตโนมัติ · ค่าสมาชิกผู้ขนส่งรายคัน (2026-12-05)

**ราคา Mode A** `backend/db/grant_group_buy_pricing_mode.sql` — `group_buy.pricing_mode` delivered (Mode B, ค่าเริ่มต้น) | split (Mode A)
เลือกตอนแปลง (`POST /admin/group-buys/:id/convert { pricing_mode }`) แล้วล็อก (trigger `group_buy_pricing_mode_lock`) ·
`auction_bid_destination.product_unit_price/transport_unit_price` (delivered = ผลรวม) · `group_buy_award_line.product_unit_price/transport_unit_price/transport_amount` ·
`group_buy_delivery_note.pricing_mode/transport_unit_charge/transport_charge` (unit_price/amount = สินค้าเท่านั้น; transport_price เดิม = ค่าขนส่งของผู้ขนส่งที่ผู้ขายตกลงไว้)
· `invoice.transport_amount` · `split_group_buy_award()` / `confirm_group_buy_award()` แยกค่าขนส่ง (สัญญา/PO ราคาต่อหน่วย = ราคาสินค้า, PO ยอดรวมทั้งสอง)
· เสนอราคา `POST /procurement/auctions/:id/bids { product_unit_price, destination_prices: [{ participant_id, transport_unit_price }] }` (`lib/groupBuyBids.js`)
— ส่ง delivered_unit_price ปน = invalid_transport_unit_price · Mode B ส่งราคาสินค้า = product_price_only_for_split_pricing
· ตรวจค่าใช้จ่ายซ้ำ: ใบแจ้งหนี้ = ยอดสินค้า (หลังตรวจรับ) + ค่าขนส่งครั้งเดียว · การหักคุณภาพ/คืนสินค้าคิดจากราคาสินค้า · ค่าธรรมเนียมการขายฐาน = ยอด − ค่าขนส่ง

**หักค่าธรรมเนียมอัตโนมัติ** `backend/db/grant_platform_fee_auto.sql` — บัญชี `fee_revenue` ของแพลตฟอร์ม (`procurement.fee_revenue_account()`)
· `trg_invoice_paid_seller_fee` จ่ายผ่าน ledger (`paid_entry_id`) → `ledger.transfer_funds(ผู้ขาย → fee_revenue, 'FeeCharge')` → `seller_fee_charge.status = paid, settled_via = ledger_auto`
(หักไม่สำเร็จ = คงรอชำระ ไม่ทำให้การชำระใบแจ้งหนี้ล้ม) · `transport_fee_charge` (TF-…) เกิดจาก trigger `transport_booking_fee` เมื่องานขนส่ง delivered
· `procurement.pay_transport_booking(booking, seller)` ผู้ขาย → ผู้ขนส่ง (เต็มจำนวน) แล้วผู้ขนส่ง → fee_revenue (เฉพาะยอดที่ยัง due) ในธุรกรรมเดียว
· `transport_booking.paid_at/payment_method/paid_entry_id/payment_ref/paid_on`
· API `POST /procurement/transport/bookings/:id/pay { method: ledger | offline }` · ผู้ขนส่ง `GET /procurement/transport-fees/mine`, `POST /transport-fees/:id/report`
· แอดมิน `/admin/transport-fees/charges` (+ confirm | reject | waive) · เสริม `settled_via` ในค่าธรรมเนียมการขาย

**ค่าสมาชิกผู้ขนส่งรายคัน** `backend/db/grant_carrier_membership.sql` (ตัดสิน 2026-12-05: คิดรายคัน แยก ปิกอัพ/6 ล้อ/10 ล้อ/รถพ่วง) —
`carrier_membership_config` (required = false ช่วงนำร่อง, grace_days, วิธีชำระ) · `carrier_membership_rate` (wheel_class × รายเดือน/รายปี; 0 ทั้งคู่ = ฟรี)
· `carrier_membership` (รายองค์กร: waived, suspended) · `carrier_vehicle_membership` (รายคัน: paid_until) · `carrier_membership_payment(_vehicle)` (CM-…; ยอดคำนวณที่ระบบ; รอตรวจได้ 1 รายการ)
· `is_transport_provider()` = KYB + Logistics (นิยามเดิม) · `transport_member_status()` / `is_transport_member()` = ผู้ให้บริการ + (ไม่บังคับ | ยกเว้น | มีรถใช้งาน ≥ 1 คันที่
`vehicle_membership_ok()`) และไม่ถูกระงับ · `confirm_carrier_membership_payment()` ต่ออายุรายคันจากวันหมดอายุเดิม
· งานใหม่ (ประกาศ/เสนอค่าขนส่ง/ตลาดข้าว) ต้องเป็นสมาชิก (`transport_membership_required`) · งานที่ได้รับแล้ว (รายการงาน/สถานะ/ถอนข้อเสนอ/เรียกใช้ผู้ขนส่งที่ตกลงไว้/เที่ยวรถ)
ใช้ provider · เที่ยวรถที่ใช้รถยังไม่ชำระ → คำเตือน `vehicle_membership_unpaid`
· API ผู้ขนส่ง `GET /procurement/carrier-membership/mine`, `POST /procurement/carrier-membership/payments { plan, periods, vehicle_ids, paid_on, bank_ref }`
· แอดมิน `GET /admin/carrier-membership`, `PUT …/config { required, grace_days, payment_instructions, rates }`, `PUT …/orgs/:orgId { waived, status, note }`,
`PUT …/vehicles/:vehicleId { paid_until }`, `POST …/payments/:id/confirm | reject`
· ทดสอบ `test/groupBuyPricingMode.db.test.js`, `test/platformFeeAuto.db.test.js`, `test/carrierMembership.db.test.js`

## 19. ระยะ 3 ส่วน A — ผู้ขายหลายราย หลายคลัง + ตัวคำนวณแผนจัดซื้อ (2026-12-05)

ข้อตัดสินใจ (5 ธ.ค. 2569): ผู้ซื้อจ่ายตามราคาผู้ขายที่ได้รับจัดสรร (ไม่มีกองกลางปรับราคา — Price Pool แสดงเป็นราคาเฉลี่ยอ้างอิง) ·
แบ่งปริมาณของผู้ซื้อให้หลายผู้ขายได้แต่ให้น้อยที่สุด (แบ่งเมื่อกำลังจัดส่งไม่พอ) · ตัวคำนวณอยู่ใน backend เดิม (ย้ายเป็น service Python ได้ภายหลังด้วย input/output เดิม)

`src/lib/groupBuyOptimizer.js` (ฟังก์ชันล้วน) — `optimize({ destinations, offers })`: Branch & Bound (เริ่มจาก regret-greedy, จำกัด 250,000 โหนด)
มอบปลายทางทั้งก้อนให้ข้อเสนอ (ผู้ขาย × คลัง) เดียวให้ต้นทุนรวมถึงปลายทางต่ำสุดภายใต้กำลังจัดส่ง → ปลายทางที่รับทั้งก้อนไม่ได้ใช้ `fewestPieces()`
(จำนวนชิ้นน้อยที่สุดก่อน แล้วถูกที่สุด) → ได้ต่ำกว่าขั้นต่ำของคลัง = ตัดคลังนั้นแล้วคำนวณใหม่ · `comparePlans()` เทียบผู้ขายรายเดียวที่ดีที่สุด + ผลประหยัดเทียบราคาฐาน

`backend/db/grant_group_buy_multi_seller.sql` — `group_buy.award_strategy` single | multi (ล็อก) · `group_buy_participant.baseline_unit_price`
· `group_buy_supply_offer(_line)` ข้อเสนอรายคลัง · `group_buy_award.strategy/plan` (seller_org_id/winning_bid_id ว่างได้สำหรับ multi)
· `group_buy_award_line.line_id/seller_org_id/supply_offer_id/warehouse/split` (PK ใหม่ line_id; decision เพิ่ม seller_declined)
· `group_buy_award_seller` (ปริมาณที่ได้/อนุมัติ, awaiting → pending | accepted | declined | dropped, ผู้ขนส่งที่ตกลงไว้ของผู้ขายรายนั้น)
· ใบส่งสินค้า unique (group_buy, participant, seller) · `refresh/seller_decide/confirm_group_buy_award_multi()` และตัวเดิมส่งต่อตาม strategy

`src/lib/groupBuyMulti.js` — `readSupplyOffer()`, `closeMultiSellerAuction()` (เรียกจาก `closeAndAwardAuction()`; ไม่มีข้อเสนอ = ปิดไม่มีผล)
· API `PUT /procurement/group-buy-auctions/:auctionId/supply-offers` (offer_id = แก้), `POST …/supply-offers/:offerId/withdraw`
· `POST /procurement/auctions/:id/bids` ในรอบ multi → 409 ให้ใช้ข้อเสนอรายคลัง · `GET /group-buys/:id/award` แนบ plan, sellers, my_lines
· แอดมิน `POST /admin/group-buys/:id/convert { award_strategy }` (multi ต้อง sealed) · สหกรณ์เข้าร่วม `{ baseline_unit_price }`
· ทดสอบ `test/groupBuyOptimizer.test.js` (เทียบ brute force), `test/groupBuyMultiSeller.db.test.js`

ส่วนถัดไปของระยะ 3: แบ่งต้นทุนร่วม (ค่าขนส่งรวมเที่ยว/จุดแวะ) · เทียบแผนหลายทางเลือกให้ผู้ซื้อเลือก · รายงานผลประหยัดรายรอบ/ผู้ขาย/ผู้ขนส่ง

