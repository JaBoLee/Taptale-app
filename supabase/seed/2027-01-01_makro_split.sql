-- 1 ม.ค. 2570 บอสแจ้ง: Makro จ่าย 2,635 (ธนาคาร 28 ธ.ค.) ได้ของตามบิล 888 · ค้าง 1,747 รอเงินคืนหรือของ (รันซ้ำได้)
do $$
declare u uuid; r ledger; b uuid; n int;
begin
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  select count(*) into n from ledger where id::text like 'a450dca8-%' and amount = 888 and vendor = 'Makro';
  if n <> 1 then raise exception 'makro 888 found %', n; end if;
  select * into r from ledger where id::text like 'a450dca8-%';
  select count(*) into n from bank_txns where amount = 2635 and occurred_at::date = '2026-12-28';
  if n <> 1 then raise exception 'bank 2635 found %', n; end if;
  select id into b from bank_txns where amount = 2635 and occurred_at::date = '2026-12-28';

  if r.paid_on is distinct from '2026-12-28' then
    perform ledger_edit(r.id, '{"paid_on":"2026-12-28"}', 'วันที่เงินออกตามอีเมลธนาคาร (ยอดโอนรวม 2,635)');
  end if;
  if not exists (select 1 from ledger where vendor = 'Makro' and amount = 1747 and entry_date = '2026-12-28') then
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, channel, paid_on, invoice_to_hp, needs_check, created_by)
    values ('2026-12-28', 'expense', 1747, r.category, 'Makro', 'จ่ายไป 2,635 ได้ของ 888 · ส่วนที่ยังไม่ได้ของ', 'manual', 'transfer', '2026-12-28', r.invoice_to_hp,
            'รอ Makro คืนเงินหรือส่งของ 1,747', u);
  end if;
  update bank_txns set status = 'posted', ledger_id = r.id where id = b and status = 'new';
end $$;
select json_build_object('rows', (select json_agg(json_build_array(amount, paid_on, needs_check)) from ledger where vendor = 'Makro' and entry_date = '2026-12-28'),
  'bank', (select json_agg(json_build_array(amount, status)) from bank_txns where amount in (2635, 1000) and occurred_at > '2026-12-28'),
  'fn', (select count(*) from pg_proc where proname = 'ledger_to_drawer'), 'bal', book_balance('2026-12-31')) as r;
