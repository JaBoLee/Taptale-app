-- 1 ธ.ค. 69: ตรวจรูปใบเสร็จ/สลิป ใน Drive ตั้งแต่ 14 พ.ย. — ทุกใบลงบัญชีแล้ว ไม่มีใบตกหล่น · แก้รายละเอียด:
-- 1) 13/10 2,303 ผู้ขาย "ห้างหุ้นส่วนสามัญ แท่นฮอลเดล" (OCR ชื่อลูกค้า) → Makro · ใบกำกับในนามห้าง 004901593443
update public.ledger set vendor = 'Makro (บมจ. ซีพี แอ็กซ์ตร้า สาขาบางบอน)', doc_no = '004901593443', invoice_to_hp = true, entity = 'hp', channel = coalesce(channel, 'transfer')
where id = '69eb2c42-b795-4f5f-82d0-2a6d2cb15308' and vendor = 'ห้างหุ้นส่วนสามัญ แท่นฮอลเดล';

-- 2) 27/11 Makro (ส่งถึงร้าน, พนักงานถ่ายรูปผ่านแอป) ลงไว้ 3,153.09 = ยอดก่อน VAT ที่ AI อ่าน · ยอดจริง 3,179.00 (QR พร้อมเพย์)
--    ใบกำกับในนามห้าง 004901638814 → แก้รายละเอียด + ใส่รายการสินค้า + ลงส่วนต่าง 25.91 (ไม่แก้ยอดเดิม)
update public.ledger set vendor = 'Makro (บมจ. ซีพี แอ็กซ์ตร้า สาขาบางบอน)', doc_no = '004901638814', invoice_to_hp = true, entity = 'hp',
  evidence_url = coalesce(evidence_url, 'https://drive.google.com/file/d/16U6o8kHAcrRW3t_kylNqNG0C5NwX8p1D/view'),
  description = coalesce(description, 'Makro ส่งถึงร้าน 27/11 · ยอดจริง 3,179 (มีแถวส่วนต่าง 25.91)')
where id = 'abf4e4b6-ac24-46a5-beb4-eaae92f4cf94';
insert into public.ledger_lines (ledger_id, description, qty, unit, unit_price, amount, sort)
select 'abf4e4b6-ac24-46a5-beb4-eaae92f4cf94', v.n, v.q, 'ชิ้น', v.p, v.a, v.s from (values
 ('กระเทียมไทยแกะกลีบ 500 ก.', 4, 52.00, 208.00, 0),
 ('เอโร่ สะโพกไก่ติดกระดูกแช่แข็ง 2 กก.', 10, 238.00, 2380.00, 1),
 ('เซพแพ็ค เฟรนช์ฟรายส์แช่แข็ง ขนาด 10 มม. เส้นตรง 2 กก.', 1, 99.00, 99.00, 2),
 ('มีนาฟู้ดส์ เนื้อวัวบดแช่แข็ง 1 กก.', 1, 195.00, 195.00, 3),
 ('เอโร่ เอ็นไก่ทอด 800 ก.', 1, 229.00, 229.00, 4),
 ('เฮล บลูบอย น้ำหวานเข้มข้น กลิ่นสละ 710 มล.', 1, 68.00, 68.00, 5)) v(n, q, p, a, s)
where not exists (select 1 from public.ledger_lines where ledger_id = 'abf4e4b6-ac24-46a5-beb4-eaae92f4cf94');
insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, doc_no)
select '2026-11-27', 'expense', 25.91, 'food', 'Makro (บมจ. ซีพี แอ็กซ์ตร้า สาขาบางบอน)', 'ส่วนต่าง: ลงไว้ 3,153.09 (ยอดก่อน VAT) ยอดจริง 3,179.00', 'manual', 'transfer', 'hp', true, '004901638814'
where not exists (select 1 from public.ledger where doc_no = '004901638814' and amount = 25.91);

-- 3) 28/11 124 ป้าย Makro แต่รูปเป็นบิล 7-Eleven 2 ใบ (70 + 54)
update public.ledger set vendor = '7-Eleven' where id = '40aeadeb-fd2e-4779-943a-64b78056b8d2' and vendor = 'Makro';
update public.receipts set supplier_hint = '7-Eleven' where id = '6e0558b0-1d52-431c-8744-4b442d65a3c9' and supplier_hint = 'Makro';

-- 4) สลิป พ.ย. ที่ลงชื่อผู้จ่าย (บัญชีห้าง/KPlus) แทนผู้รับ
update public.ledger set vendor = 'น.ส. อัญชญา เจียรกุล (นักดนตรี)' where entry_date = '2026-11-22' and amount = 2000 and vendor = 'หสม. เทป แบ';
update public.ledger set vendor = 'น.ส. วณิชชา เพียรกอบกู้ (นักดนตรี)' where entry_date = '2026-11-15' and amount = 1600 and vendor = 'KPlus (KBank)';

select entry_date, amount, vendor, doc_no, invoice_to_hp, (select count(*) from public.ledger_lines x where x.ledger_id = l.id) n
from public.ledger l where id in ('69eb2c42-b795-4f5f-82d0-2a6d2cb15308', 'abf4e4b6-ac24-46a5-beb4-eaae92f4cf94', '40aeadeb-fd2e-4779-943a-64b78056b8d2') or doc_no = '004901638814'
   or (entry_date in ('2026-11-15','2026-11-22') and vendor like '%นักดนตรี%');
