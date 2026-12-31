# แอป AgroLink (App Store และ Google Play)

แอปเดียวสำหรับสมาชิกทุกพอร์ทัล เปิดหน้าเว็บจริงที่ `https://www.agrolinkthai.com/app.html` แก้หน้าเว็บแล้วแอปเปลี่ยนตามทันที ไม่ต้องส่งแอปใหม่
ต้องส่งแอปรุ่นใหม่เฉพาะเมื่อเปลี่ยนไฟล์ในโฟลเดอร์ `mobile/` เช่น รูปแอป สิทธิ์ใช้กล้อง หรือความสามารถใหม่ของเครื่อง

รหัสแอป `com.agrolinkthai.app` (ส่งขึ้นสโตร์แล้วเปลี่ยนไม่ได้)

## ไฟล์สำคัญ

- `capacitor.config.json` ที่อยู่เว็บและค่าของแอป
- `art/` ต้นฉบับรูปแอป · `icons.py` สร้างทุกขนาด
- `www/offline.html` หน้าที่เห็นเมื่อไม่มีอินเทอร์เน็ต
- `store/` ภาพสำหรับหน้าสโตร์ ชื่อและตำแหน่งในภาพเป็นข้อมูลตัวอย่าง
- `../frontend/app.html` หน้าแรกของแอป · `../frontend/js/app-mode.js` แถบล่าง สแกน QR แชร์ไฟล์ และการซ่อนส่วนที่ไม่ใช้ในแอป
- เพิ่มหน้าเว็บใหม่แล้ว รัน `node tools/app-pages.js` ให้หน้านั้นมีแถบของแอป

## สร้างแอป

GitHub > Actions > เลือก **แอป Android** หรือ **แอป iPhone** > Run workflow > ใส่เลขรุ่น

กุญแจอยู่ที่ GitHub > Settings > Secrets and variables > Actions เท่านั้น ห้ามใส่ในโปรเจกต์หรือส่งในแชท

| ชื่อ | ใช้ทำอะไร | ได้จาก |
|---|---|---|
| ANDROID_KEYSTORE_BASE64 | ไฟล์สำหรับ Google Play | `tools\make-app-key.bat` |
| ANDROID_KEYSTORE_PASSWORD | รหัสของกุญแจนั้น | ตั้งเองตอนรันไฟล์ข้างบน |
| APPLE_TEAM_ID | ส่งขึ้น TestFlight | developer.apple.com > Membership |
| ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8 | ส่งขึ้น TestFlight | App Store Connect > Users and Access > Integrations (สิทธิ์ Admin) |

ไม่มีกุญแจก็รันได้: Android ได้ APK สำหรับลองในโทรศัพท์ · iPhone ตรวจว่าสร้างแอปได้
