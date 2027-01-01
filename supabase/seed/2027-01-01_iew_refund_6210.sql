-- 1 ม.ค. 2570: ยอดคืนอิ้ว 6,210 (3 ธ.ค.) = GO พิคานย่า 1,350 (ส่งจริง 1,179.60) + GO สันนอก 2,601.75 + เครื่องซีล 1,681 + VFOODS 578
-- GO ทั้งสองใบและ VFOODS ลงไว้แล้ว → ยกเลิกแถวรวม ลงเครื่องซีล แก้ VFOODS · ยอดคงเหลือไม่เปลี่ยน (รันซ้ำได้)
do $$
declare u uuid; n int; x uuid; before jsonb; after jsonb; ds date[] := array['2026-10-31','2026-11-30','2026-12-10','2026-12-31']::date[]; b0 numeric; b1 numeric;
begin
  if exists (select 1 from ledger where vendor = 'Shopee' and amount = 1681 and entry_date = '2026-11-06') then return; end if;
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  select count(*) into n from ledger where (left(id::text, 8), amount) in (('266a0a04', 6210), ('a4523740', 1179.60), ('442c51e9', 2601.75), ('ac19f17c', 413));
  if n <> 4 then raise exception 'rows %', n; end if;
  select jsonb_agg((select sum(case key when 'expense' then -value::numeric else value::numeric end) from jsonb_each_text(book_balance(d))) order by d) into before from unnest(ds) d;

  select id into x from ledger where left(id::text, 8) = 'ac19f17c';
  perform ledger_edit(x, '{"amount":578}', 'ยอดตัดบัตรจริงตามรายการของอิ้ว');
  -- ชดเชย ณ สิ้น พ.ย. ก่อน แล้วค่อยแก้ของ 3 ธ.ค.
  select (before->>1)::numeric into b0;
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into b1 from jsonb_each_text(book_balance('2026-11-30'));
  if b1 <> b0 then insert into capital_moves (move_date, kind, amount, note, created_by) values ('2026-11-17', 'adjust', b0 - b1, 'ชดเชยแก้ยอด VFOODS 413 → 578 (อิ้วจ่ายไปก่อน คืน 3 ธ.ค.)', u); end if;

  select id into x from ledger where left(id::text, 8) = '266a0a04';
  perform ledger_cancel(x, 'ยอดรวม 4 บิล ซ้ำกับบิลจริงที่ลงแยกไว้');
  insert into ledger (entry_date, direction, amount, category, vendor, description, source, channel, paid_on, invoice_to_hp, created_by)
  values ('2026-11-06', 'expense', 1681, 'equipment', 'Shopee', 'เครื่องซีลสูญญากาศ SGE VC77 · อิ้วจ่ายไปก่อน คืน 3 ธ.ค.', 'manual', 'transfer', '2026-12-03', false, u);
  insert into capital_moves (move_date, kind, amount, note, created_by) values ('2026-12-03', 'adjust', -4529, 'ชดเชยยกเลิกยอดรวมคืนอิ้ว 6,210 (บิลจริงลงแยกแล้ว · คืนเกิน 169.65 เพราะ GO ส่งของจริง 1,179.60 จาก 1,350)', u);

  select jsonb_agg((select sum(case key when 'expense' then -value::numeric else value::numeric end) from jsonb_each_text(book_balance(d))) order by d) into after from unnest(ds) d;
  if before is distinct from after then raise exception 'balance % -> %', before, after; end if;
end $$;
select json_build_object('exp', (select sum(amount) from ledger where direction = 'expense' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31'),
  'bal', book_balance('2026-12-31'), 'go', (select json_agg(json_build_array(amount, channel, reimbursed_at, reimbursed_channel)) from ledger where left(id::text, 8) in ('a4523740', '442c51e9'))) as r;
