-- 2 ม.ค. 2570: Makro 23 ธ.ค. ลงซ้ำ · สลิป 1,380 = ส่วน QR ของใบเสร็จ 1,005 (QR 608.56 + คูปอง 396.44) และ 1,274 (QR 771.44 + คูปอง 502.56)
-- บอสสั่ง: ยกเลิกแถวสลิป แล้วแก้ 2 ใบเสร็จเป็นยอดที่จ่ายจริง · รายจ่ายลด 2,279 ยอดคงเหลือเพิ่ม 2,279 ตั้งแต่ 23 ธ.ค. (รันซ้ำได้)
do $$
declare u uuid; n int; a uuid; b uuid; s uuid; d0 numeric; d1 numeric;
begin
  select id into s from ledger where left(id::text, 8) = 'ef66fc38' and amount = 1380;
  if s is null then return; end if;
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  select id into a from ledger where left(id::text, 8) = '25632a62' and amount = 1005;
  select id into b from ledger where left(id::text, 8) = '7ea18c33' and amount = 1274;
  if a is null or b is null then raise exception 'receipts changed'; end if;
  select sum(amount) into d0 from ledger where direction = 'expense';

  perform ledger_cancel(s, 'สลิปนี้คือเงินที่จ่ายใบเสร็จ Makro 2 ใบของวันเดียวกัน (ลงซ้ำ)');
  perform ledger_edit(a, '{"amount":608.56}', 'ยอดโอนจริง QR 608.56 (ใบเสร็จ 1,005 ใช้คูปอง 396.44)');
  perform ledger_edit(b, '{"amount":771.44}', 'ยอดโอนจริง QR 771.44 (ใบเสร็จ 1,274 ใช้คูปอง 502.56)');

  select sum(amount) into d1 from ledger where direction = 'expense';
  if d0 - d1 <> 2279 then raise exception 'diff %', d0 - d1; end if;
end $$;
select json_build_object('exp', (select sum(amount) from ledger where direction = 'expense' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31'),
  'bal', book_balance('2026-12-31'), 'makro', (select json_agg(amount order by amount) from ledger where entry_date = '2026-12-23' and vendor like 'Makro%')) as r;
