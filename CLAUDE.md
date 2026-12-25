# CLAUDE.md – Tap&Tale (ฉบับสั้น อ่านไฟล์นี้ก่อนเริ่มงาน)

แอปหลังร้าน (PWA) ของร้านคราฟต์เบียร์ · ผู้ใช้คือ "บอส" ใช้ผ่านมือถือ ตอบไทย สั้น เอาคำตอบขึ้นก่อน
รายละเอียดเก่าทั้งหมดอยู่ใน `docs/history.md` → **grep เฉพาะคำที่ต้องใช้ อย่าอ่านทั้งไฟล์**
จบงานทุกครั้ง: แก้ส่วน "สถานะ" กับ "ค้างอยู่" ในไฟล์นี้ให้ทันสมัย (แทนที่ ไม่ต่อท้าย) · รายละเอียดยาวต่อท้าย docs/history.md · อัปเดตเอกสารโปรเจกต์ `claude/taptale-status.md`

## กติกาที่ห้ามพลาด
- **repo เป็น public**: ห้ามใส่รหัสผ่าน คีย์ รหัสเปิด PDF หรือเลขบัญชีธนาคารเต็มลงไฟล์ใด ๆ
- Claude ไม่พิมพ์รหัสลับ/รหัสผ่านลงช่องใด ๆ — บอสวางเอง · การปิด Verify JWT และการตั้งค่าบัญชี Google บอสกดเอง
- **ห้ามอ่าน/ลงบัญชีธนาคารส่วนตัวของบอสเด็ดขาด** · กล่องเมล mathfirststep มีเมลธนาคารส่วนตัวปน อ่านได้เฉพาะเมลจาก/ถึง chancharoen636@gmail.com ทีละฉบับ (ห้ามเปิดหรือติดป้ายทั้ง thread)
- ฐานข้อมูล: เพิ่มไฟล์ใหม่ใน supabase/migrations/ เท่านั้น ห้ามแก้ไฟล์ที่รันแล้ว · ทุกตารางเปิด RLS (เจ้าของได้ทุกอย่าง พนักงานเฉพาะที่จำเป็น)
- สต๊อก/เงินบันทึกต่อท้าย ไม่เขียนทับ · แก้รายการบัญชีผ่าน rpc `ledger_edit` / `ledger_cancel` / `ledger_restore` เท่านั้น
- ข้อความบนจอผ่าน i18n ครบ th/en/my · สีใช้ token ใน src/index.css · ปุ่มสูงอย่างน้อย 44px
- ไม่ใช้ Google Apps Script · ไม่ใช้ LINE · ระบบไม่สั่งของเอง
- ไม่นำบิล POS มาเป็นยอดขายแล้ว (ใช้เป็นหลักฐานหาสาเหตุได้)

## ระบบ
- React + Vite + TS + Tailwind · push main → GitHub Pages อัตโนมัติ https://jabolee.github.io/Taptale-app/
- Supabase ref `ddmltpvqvuvxqcflrrvj` · migration รันแล้วถึง **0034** · ล็อกอิน `<username>@taptale.local`
- Edge Functions: manage-users, translate, google-sync (สำรองลงชีท จันทร์+พฤหัส 07:00), account-sync (ชีทบัญชี 05:00), receipt-inbox (AI อ่านบิล 04:30), bank-mail (อ่านเมลธนาคาร 04:00)
- ผู้ใช้: เจ้าของ boss (= อาลี/จารย์ลี), อิ้ว (= ภูริทัต), โบ, นัท (= อภิวัฒน์) · วิชัย = ชื่อเจ้าของบัญชีธนาคารที่ร้านใช้ · พนักงาน Kat (กะเช้า), Jo (เย็น), JC (ดึก)

## กฎธุรกิจหลัก
- วันทำการตัด 06:00 · ยอดขายตั้งแต่ 13 ธ.ค. 2569 = ใบปิดกะ `pay_qr/pay_cash/pay_card` บวกลบ `payment_fixes` · ก่อนหน้านั้น = pos_bills
- พนักงานต้องกรอกยอดตามใบ Handover **ก่อนแก้** แล้วลงช่องทางผิดแยก ถ้ากรอกยอดหลังแก้จะถูกหักซ้ำ
- ในนาม: ห้างหุ้นส่วน = hp, อิ้ว = iew · บัญชี KBank ห้าง = hp นอกนั้น iew
- ยอดคงเหลือ = `book_balance(date)` = capital_moves + ยอดขาย + รายรับ − รายจ่าย (ตาม paid_on) · ปรับยอด = capital_moves kind adjust
- รับถังเบียร์ → รายจ่าย source keg รอเลือกจ่ายจากไหน · แถวส่วนต่างราคาถังมี ledger.keg_id
- บิลประจำ `create_recurring_bills()` 06:10 คัดลอกยอดครั้งก่อน จับจากชื่อผู้ขาย (ค่าเน็ตต้องชื่อ "Advanced MPay")

## ไฟล์สำคัญ
- บัญชี: src/pages/Accounting.tsx · ตรวจธนาคาร + คำแนะนำ: src/lib/bankRecon.ts (ฟังก์ชันล้วน: matchTxns, inflows, closeIssues, flowTip, closeTip, missTip) + src/components/BankMailTab.tsx
- ปิดกะ: src/pages/ShiftClose.tsx · หน้าเจ้าของ: OwnerHome + lib/ownerTodo.ts · หน้าที่ประจำ: lib/duties.ts
- ยอดขาย/ชีท: supabase/functions/account-sync/logic.ts (closeDayRows, CLOSE_SALES_FROM)

## วิธีทำงาน
- รัน SQL: เก็บเป็นไฟล์ใน supabase/seed (รันซ้ำได้) → push → เบราว์เซอร์ในแอปเดสก์ท็อป เปิด `/sql/new` → ดึงไฟล์จาก raw.githubusercontent.com/<commit> ใส่ `monaco.editor.getModels()[0].setValue()` → screenshot → กด Run → อ่าน `[role=gridcell]` · ทั้งไฟล์เป็น transaction เดียว ผิดแล้วย้อนหมด
- rpc ที่ต้องเป็นเจ้าของ: ตั้ง `request.jwt.claims` เป็นผู้ใช้ boss ก่อน (ดูตัวอย่าง seed/2026-12-25_jc_and_dup800.sql) · ทดลองบนข้อมูลจริง: จบบล็อกด้วย raise exception ให้ย้อน
- deploy ฟังก์ชัน: `python3 scripts/bundle_fn.py <ชื่อ>` → วางใน `/functions/<ชื่อ>/code` → Deploy updates
- ก่อน push: `npx tsc --noEmit` + `npx vite build` · ตรวจ key ภาษาให้ครบ 3 ไฟล์

## สถานะ (25 ธ.ค. 2569)
- ใช้งานแล้ว: แก้/ยกเลิก/กู้คืนรายการบัญชีในแอป · รายงาน "ตรวจกับธนาคาร" พร้อมคำแนะนำสาเหตุ + ปุ่มแก้ตามที่แนะนำ
- แก้ข้อมูลแล้ว: เทียบเมลธนาคาร 17–24 ธ.ค. (ลงรายจ่ายที่ขาด 5 รายการ, ปรับยอด +692.05 และ −400), ใบปิดกะ JC 18 และ 23 ธ.ค., ยกเลิก West Coast IPA 800 และค่าเน็ต 1,052.74 ที่ซ้ำ
- bank-mail ทำงานแล้ว (ทดสอบจริง 25 ธ.ค. 12:29: อ่าน 9 ฉบับ ตรงกับที่ลงไว้ทั้ง 9 ไม่มีเมลส่วนตัวปน) · บอสสั่ง: บันทึกลง bank_txns สำเร็จแล้วย้ายเมลฉบับนั้นไปถังขยะ Gmail (UID MOVE ทีละฉบับ · อ่านไม่ออก/ส่วนตัว/บันทึกล้ม = ไม่แตะ) · ผลล่าสุดดู app_settings.bank_mail_last · รอบอัตโนมัติแรก 26 ธ.ค. 04:00 ยังไม่ได้เช็ค

## ค้างอยู่
1. ใบเสร็จที่ขาด: Makro 1,380 (23 ธ.ค.), ดื่มได้ดื่มดีย์ 4,156 (24 ธ.ค.)
2. เมล SCB ยังไม่รองรับ (ต้องมีเมลตัวอย่าง) · เงินบัตรเข้าบัญชียังไม่ได้ตรวจ
3. ledger_history, recon_ok, bank_txns ยังไม่อยู่ในสำรองลงชีท
4. คู่มือ PDF (13 ธ.ค.) ยังไม่มีเรื่องแก้รายการและตรวจธนาคาร · ไม่มีฉบับพม่า
5. เครดิตค่าเบียร์ LazyBoy 30 วัน เป็นค่าสมมติ รอบอสยืนยัน
6. docs/history.md และ seed เก่ามีเลขบัญชีร้านและชื่อคนอยู่ใน repo public → รอบอสตัดสินใจ
