-- 1 ธ.ค. 69: ใบเสร็จ พ.ย. ที่บอสส่งมา (ในนาม หสม. แทป แอนด์ เทล 0992004518750 ทั้ง 3 ใบ)
-- 1) Hoppiness INV-202611-038 9,287.60 (โอน KBank 19/11) — ยังไม่มีในบัญชี → ลงใหม่
-- 2) Foodiva 26037236 6,849 (C.O.D. ไม่ระบุวิธีจ่าย → เจ้าของเลือก "จ่ายด้วย" ในแอป) — ยังไม่มี → ลงใหม่
-- 3) Beervana HS26110017 1,000 หัวเทป 2 อัน — มีแล้ว (26/11 import) → แก้รายละเอียด: ในนามห้าง, เลขที่, หมวดอุปกรณ์, รายการสินค้า
do $$
declare h uuid; f uuid;
begin
  if not exists (select 1 from public.ledger where doc_no = 'INV-202611-038') then
    insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, doc_no)
    values ('2026-11-19', 'expense', 9287.60, 'beer', 'Hoppiness Distribution Co., Ltd.', 'เบียร์กระป๋อง Badlands 26 กระป๋อง (รวม VAT 607.60) · ใบเสร็จ 20/11', 'manual', 'transfer', 'hp', true, 'INV-202611-038')
    returning id into h;
    insert into public.ledger_lines (ledger_id, description, qty, unit, unit_price, amount, sort) values
     (h, 'Badlands: Sit, 473 ML', 3, 'กระป๋อง', 342.40, 1027.20, 0),
     (h, 'Badlands: Less, 473 ML', 5, 'กระป๋อง', 342.40, 1712.00, 1),
     (h, 'Badlands: Fat Joe, 473 ML', 5, 'กระป๋อง', 363.80, 1819.00, 2),
     (h, 'Badlands: Joy, 473 ML', 3, 'กระป๋อง', 363.80, 1091.40, 3),
     (h, 'Badlands: Liam, 473 ML', 5, 'กระป๋อง', 363.80, 1819.00, 4),
     (h, 'Badlands: I See, 473 ML', 5, 'กระป๋อง', 363.80, 1819.00, 5);
  end if;

  if not exists (select 1 from public.ledger where doc_no = '26037236') then
    insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, doc_no, needs_check)
    values ('2026-11-26', 'expense', 6849.00, 'food', 'บริษัท ฟู้ดดีวา จำกัด (FOODIVA)', 'เนื้อวัวออสเตรเลีย · ใบส่งสินค้า C.O.D. รับของ 25/11', 'manual', null, 'hp', true, '26037236', 'เลือกว่าจ่ายด้วยอะไร (โอน/เงินสดเจ้าของ)')
    returning id into f;
    insert into public.ledger_lines (ledger_id, description, qty, unit, unit_price, amount, sort) values
     (f, 'Aust.Beef MAC Angus 200Days Rump Cap 3', 1.82, 'กก.', 800, 1456.00, 0),
     (f, 'Aust.Beef MAC Angus 200Days Rump Cap 3', 1.82, 'กก.', 800, 1456.00, 1),
     (f, 'Aust.Beef EVB Wagyu Flap Meat 2/3', 1.66, 'กก.', 725, 1203.50, 2),
     (f, 'Aust.Beef Icon XB Wagyu Bolar Blade 8/9', 4.97, 'กก.', 550, 2733.50, 3);
  end if;

  update public.ledger set vendor = 'บริษัท เบียร์วาน่า (ไทยแลนด์) จำกัด', category = 'equipment', entity = 'hp', invoice_to_hp = true,
    doc_no = 'HS26110017', description = 'หัวเทป Rogue + Stone IPA (รวม VAT 65.42) · บิลเงินสด 27/11', needs_check = null
  where id = 'c2e8e5fb-8493-4187-b7e0-7777f44c7b6e' and doc_no is null;
  update public.ledger_lines set description = 'Rogue Tap handle', qty = 1, unit = 'ชิ้น', unit_price = 500, amount = 500
  where ledger_id = 'c2e8e5fb-8493-4187-b7e0-7777f44c7b6e' and description = 'หัวเทป';
  if not exists (select 1 from public.ledger_lines where ledger_id = 'c2e8e5fb-8493-4187-b7e0-7777f44c7b6e' and description = 'Stone IPA Tap Handle') then
    insert into public.ledger_lines (ledger_id, description, qty, unit, unit_price, amount, sort)
    values ('c2e8e5fb-8493-4187-b7e0-7777f44c7b6e', 'Stone IPA Tap Handle', 1, 'ชิ้น', 500, 500, 1);
  end if;
end $$;

select entry_date, amount, vendor, doc_no, entity, (select count(*) from public.ledger_lines x where x.ledger_id = l.id) lines,
  (select sum(amount) from public.ledger_lines x where x.ledger_id = l.id) line_sum
from public.ledger l where doc_no in ('INV-202611-038', '26037236', 'HS26110017');
