-- 29 พ.ย. 69: เงินออกใน statement ส.ค.–ต.ค. ที่จับคู่ได้แล้วแต่ยังไม่อยู่ในบัญชี (ดู CLAUDE.md)
-- ส.ค./ก.ย. ยอดสิ้นเดือนยึดยอดจริงแล้ว → ลงปรับยอดชดเชยเท่ากัน · ต.ค. ไม่ปรับ (บอสสั่ง)
insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, needs_check)
select v.d::date, 'expense', v.a, v.c, v.v, v.t, 'import', 'transfer', v.e, false, v.n
from (values
 ('2026-08-10', 259.08, 'beer', 'บจก. ดื่มได้ดื่มดีย์ (Samata)', 'VAT 7% ใบ IVT-20260700064 (ลงไว้ 3,700.92 ก่อน VAT · โอนจริง 3,960)', 'iew', null),
 ('2026-08-13', 413.00, 'beer', 'International Beverages', 'VAT 7% ถัง Mahou IPA INV/2026/2077 (ลงไว้ 5,900 · โอนจริง 6,313)', 'iew', null),
 ('2026-08-14', 83.00, 'food', 'Makro (CP แอ็กซ์ตร้า)', 'ส่วนต่าง: จ่าย 4,665 แต่ใบเสร็จรวม 4,582', 'iew', 'จาก statement ไม่พบใบเสร็จส่วนนี้'),
 ('2026-08-24', 385.72, 'beer', 'บจก. เบียร์วานา', 'VAT 7% (ลงไว้ 5,510.32 · โอนจริง 5,896.04)', 'iew', null),
 ('2026-08-25', 277.12, 'beer', 'บจก. เบียร์วานา', 'VAT 7% (ลงไว้ 3,958.92 · โอนจริง 4,236.04)', 'iew', null),
 ('2026-08-29', 1083.00, 'food', 'Makro (CP แอ็กซ์ตร้า)', 'จ่ายบิล CP แอ็กซ์ตร้า (statement SCB ภูริทัต)', 'iew', 'จาก statement ไม่มีใบเสร็จ'),
 ('2026-08-29', 365.00, 'supplies', 'Shopee', 'จ่ายบิล Shopee (statement SCB ภูริทัต)', 'iew', 'จาก statement ไม่มีใบเสร็จ'),
 ('2026-09-04', 3960.00, 'beer', 'บจก. ดื่มได้ดื่มดีย์ (Samata)', 'เบียร์กระป๋อง Samata (statement SCB ภูริทัต)', 'iew', 'จาก statement ไม่มีใบกำกับ'),
 ('2026-09-18', 7094.10, 'beer', 'บจก. ช็อปปี้เนส ดิสทริบิวชั่น', 'เบียร์กระป๋อง (statement KBank วิชัย)', 'iew', 'จาก statement ไม่มีใบเสร็จ'),
 ('2026-10-02', 566.58, 'utilities', 'การประปานครหลวง', 'ค่าน้ำ (statement SCB วิชัย)', 'iew', 'จาก statement ไม่มีใบแจ้งหนี้'),
 ('2026-10-10', 7600.00, 'beer', 'นาย ภาณุพงศ์ เปล่งขำ (พี่นุ)', 'ค่าเบียร์สด (บอสยืนยัน · statement KBank ห้าง)', 'hp', null),
 ('2026-10-11', 1538.00, 'supplies', 'ไทวัสดุ', 'ชำระ ไทวัสดุ (statement KBank ห้าง)', 'hp', 'จาก statement ไม่มีใบเสร็จ'),
 ('2026-10-11', 327.00, 'food', 'Makro (CP แอ็กซ์ตร้า)', 'ชำระ CP แอ็กซ์ตร้า (statement KBank ห้าง)', 'hp', 'จาก statement ไม่มีใบเสร็จ'),
 ('2026-10-17', 2520.00, 'beer', 'นาย ปวริศ กอบบุญ', 'เบียร์กระป๋อง/ขวด (ร้านเดียวกับ 30/09 · statement KBank ห้าง)', 'hp', 'จาก statement ไม่มีใบเสร็จ')
) v(d, a, c, v, t, e, n)
where not exists (select 1 from public.ledger l where l.entry_date = v.d::date and l.amount = v.a and l.source = 'import' and l.vendor = v.v);

insert into public.capital_moves (move_date, kind, amount, note, source)
select v.d::date, 'adjust', v.a, v.t, 'import' from (values
 ('2026-08-31', 2865.92, 'ชดเชยรายจ่ายที่พบใน statement ส.ค. (ยอดสิ้นเดือนยึดยอดจริงเดิม)'),
 ('2026-09-30', 11054.10, 'ชดเชยรายจ่ายที่พบใน statement ก.ย. (ยอดสิ้นเดือนยึดยอดจริงเดิม)')) v(d, a, t)
where not exists (select 1 from public.capital_moves c where c.move_date = v.d::date and c.amount = v.a and c.kind = 'adjust');

select (select public.book_balance('2026-08-31')) aug, (select public.book_balance('2026-09-30')) sep, (select public.book_balance('2026-10-31')) oct;

-- คืนค่านักดนตรี 2 สลิปที่เคยตัดเป็น "สลิปซ้ำ" (statement มีเงินออกจริง) + ชดเชยปรับยอด
insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, needs_check)
select v.d::date, 'expense', 1000, 'wages', 'K Plus Wallet (เติมเงินพร้อมเพย์)', v.t, 'import', 'transfer', 'iew', false, null
from (values ('2026-08-25','ค่านักดนตรี เติมเงินพร้อมเพย์ อุมาภรณ์ (เดิมตัดเป็นสลิปซ้ำ · statement มีจริง)'),
             ('2026-09-09','ค่านักดนตรี เติมเงินพร้อมเพย์ (เดิมตัดเป็นสลิปซ้ำ · statement มีจริง)')) v(d,t)
where not exists (select 1 from public.ledger l where l.entry_date=v.d::date and l.amount=1000 and l.vendor='K Plus Wallet (เติมเงินพร้อมเพย์)');
insert into public.capital_moves (move_date, kind, amount, note, source)
select v.d::date, 'adjust', 1000, 'ชดเชยค่านักดนตรีที่คืนกลับจากสลิปซ้ำ (ยอดสิ้นเดือนยึดยอดจริงเดิม)', 'import'
from (values ('2026-08-31'),('2026-09-30')) v(d)
where not exists (select 1 from public.capital_moves c where c.move_date=v.d::date and c.amount=1000 and c.kind='adjust');
