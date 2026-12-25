-- 25 ธ.ค. บอสสั่ง: ปรับยอดเงินเข้าที่ไม่ตรงธนาคาร + บันทึกว่ายอดผิดพลาด · JC แก้ยอดบิล · ยกเลิกค่าเน็ตซ้ำ (รันซ้ำได้)
do $$
declare u uuid; n int;
begin
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- 17–22 ธ.ค. ธนาคารได้มากกว่า 692.05
  insert into recon_ok (key, note) values ('in:2026-12-17T00:22:52+00:00', 'ยอดเงินผิดพลาด 17–22 ธ.ค. ปรับ +692.05') on conflict do nothing;
  get diagnostics n = row_count;
  if n = 1 then insert into capital_moves (move_date, kind, amount, note) values ('2026-12-22', 'adjust', 692.05, 'ยอดเงินผิดพลาด 17–22 ธ.ค.: ธนาคาร 26,702.05 · ใบปิดกะ 26,010'); end if;

  -- 23 ธ.ค. POS 2 บิล 350 + 50 (09:29–09:30 กะ Kat) ลงว่าโอนแต่เงินไม่เข้าธนาคาร (−330 ในรายงาน = −400 + บิล 70 ของเช้าวันที่ 24)
  insert into recon_ok (key, note) values ('in:2026-12-23T01:48:38+00:00', 'ยอดเงินผิดพลาด 23 ธ.ค. ปรับ −400 (บิลโอน 350 + 50 เวลา 09:29–09:30 ไม่เข้าธนาคาร)') on conflict do nothing;
  get diagnostics n = row_count;
  if n = 1 then insert into capital_moves (move_date, kind, amount, note) values ('2026-12-23', 'adjust', -400, 'ยอดเงินผิดพลาด 23 ธ.ค.: บิลโอน 350 + 50 (09:29–09:30 กะ Kat) ไม่เข้าธนาคาร'); end if;

  -- JC กะคืน 18 ธ.ค.: POS มี 4 บิล 2,507 = ยอดแยกช่องทางถูก ยอดบิลรวม 2,057 พิมพ์ผิด
  update shift_closes set bill_total = 2507, bill_count = 4 where id = '1fe73da0-c3c7-4cda-9c67-c295e0b6e030' and bill_total = 2057;
  if found then insert into recon_ok (key, note) values ('close:1fe73da0-c3c7-4cda-9c67-c295e0b6e030', 'ยอดเงินผิดพลาด JC: ยอดบิล 2,057 (3 บิล) → 2,507 (4 บิล) ตาม POS') on conflict do nothing; end if;

  -- ค่าเน็ต ธ.ค.: จ่ายจริง 535 · บิลประจำ 1,052.74 คัดลอกยอด 2 เดือนของ พ.ย. มา = ซ้ำ
  -- (ใช้ชื่อเดียวกับบิลประจำ ไม่งั้นระบบสร้างบิล ธ.ค. ใหม่พรุ่งนี้เช้า และเดือนหน้าจะตั้งต้นที่ 535)
  if exists (select 1 from ledger where id = '7eddcb3a-56c3-4317-938d-3deb2a73d844' and vendor = 'AWNPostpaid') then
    perform ledger_edit('7eddcb3a-56c3-4317-938d-3deb2a73d844', '{"vendor": "Advanced MPay", "description": "ค่าเน็ต ธ.ค. (AWN Postpaid)", "category": "utilities"}', 'ใช้ชื่อเดียวกับบิลประจำ');
  end if;
  if exists (select 1 from ledger where id = 'ddd1bbe2-1f3a-4e8e-97b8-987866251903') then
    perform ledger_cancel('ddd1bbe2-1f3a-4e8e-97b8-987866251903', 'ซ้ำกับค่าเน็ตที่จ่ายจริง 535 (ยอดนี้คัดลอกจากเดือนก่อนที่จ่าย 2 เดือน)');
  end if;
end $$;
select json_build_object('adj', (select json_agg(json_build_array(move_date, amount, note)) from capital_moves where move_date >= '2026-12-20'),
  'jc', (select json_build_array(bill_count, bill_total, pay_qr + pay_cash + pay_card) from shift_closes where id = '1fe73da0-c3c7-4cda-9c67-c295e0b6e030'),
  'net', (select json_agg(json_build_array(entry_date, amount, vendor, category)) from ledger where vendor ilike '%advanced mpay%' and entry_date >= '2026-11-01'),
  'again', (select public.create_recurring_bills()),
  'recon', (select count(*) from recon_ok), 'book', book_balance('2026-12-25')) as result;
