-- 25 ธ.ค. บอสสั่ง: แก้ใบปิดกะ JC 23 ธ.ค. 04:14 + ยกเลิก West Coast IPA 800 ที่ซ้ำ (รันซ้ำได้)
do $$
declare u uuid; x uuid; n int;
begin
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- พนักงานกรอกยอดหลังแก้แล้ว แต่ลงช่องทางผิด บัตร→เงินสด 1,560 ซ้ำ จึงถูกหักสองรอบ
  update shift_closes set pay_cash = 155, pay_card = 1910
  where id = '17e30dd9-9e94-4a62-b1e1-b94576d3bc1d' and pay_cash = 1715 and pay_card = 350 and pay_qr = 9526;
  if found then
    insert into recon_ok (key, note) values ('close:17e30dd9-9e94-4a62-b1e1-b94576d3bc1d',
      'ยอดผิดพลาด JC 23 ธ.ค.: เงินสด 1,715 → 155 · บัตร 350 → 1,910 (รายการช่องทางผิด 1,560 ถูกนับซ้ำ)')
    on conflict (key) do update set note = excluded.note;
  end if;

  select count(*), min(id::text)::uuid into n, x from ledger
  where source = 'keg' and keg_id is not null and amount = 800 and entry_date = '2026-12-25' and description ilike '%West Coast IPA%';
  if n > 1 then raise exception 'found % rows', n; end if;
  if n = 1 then perform ledger_cancel(x, 'ซ้ำ: จ่ายค่าถัง West Coast IPA 5,800 ครบแล้ว'); end if;
end $$;
select json_build_object(
  'jc', (select json_build_array(bill_total, pay_qr, pay_cash, pay_card) from shift_closes where id = '17e30dd9-9e94-4a62-b1e1-b94576d3bc1d'),
  'fix', (select json_agg(json_build_array(recorded_as, actual, amount)) from payment_fixes where shift_close_id = '17e30dd9-9e94-4a62-b1e1-b94576d3bc1d'),
  'ipa', (select json_agg(json_build_array(entry_date, amount, channel, description)) from ledger where description ilike '%West Coast IPA%' and entry_date >= '2026-12-01'),
  'keg', (select json_agg(json_build_array(beer_name, received_at, cost)) from kegs where beer_name ilike '%West Coast IPA%'),
  'hist', (select json_agg(json_build_array(action, reason)) from ledger_history where before->>'description' ilike '%West Coast IPA%'),
  'book', book_balance('2026-12-25')) as result;
