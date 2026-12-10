-- LazyBoy 3 รายการล่าสุด รวม 15,600: จ่ายเงินสดโดยจารย์ลี (owner_cash) 11,000 + โอน 4,600
-- รันใน Supabase SQL editor ครั้งเดียว · ถ้าข้อมูลไม่ตรงที่คาด จะหยุดและบอกว่าเจออะไร (ไม่แก้อะไร)
do $$
declare
  rows_ uuid[];
  r record;
  holder uuid;
  cash_left numeric := 11000;
  n int; total numeric; paid_n int;
  take numeric;
  detail text;
begin
  select array_agg(id order by entry_date desc, created_at desc) into rows_ from (
    select id, entry_date, created_at from public.ledger
    where direction = 'expense' and (vendor ilike '%lazy%' or description ilike '%lazy%')
    order by entry_date desc, created_at desc limit 3) x;
  n := coalesce(array_length(rows_, 1), 0);
  select coalesce(sum(amount), 0), count(*) filter (where channel is not null)
    into total, paid_n from public.ledger where id = any(rows_);
  select string_agg(entry_date || ' ' || coalesce(vendor,'-') || ' ' || amount || ' ch=' || coalesce(channel,'ว่าง'), ' | ' order by entry_date)
    into detail from public.ledger where id = any(rows_);
  if n <> 3 or total <> 15600 or paid_n > 0 then
    raise exception 'ไม่ตรงที่คาด (ต้อง 3 รายการ รวม 15,600 และยังไม่เลือกช่องทางจ่าย): เจอ % รายการ รวม % จ่ายแล้ว % -> %', n, total, paid_n, detail;
  end if;

  select id into holder from public.profiles where role = 'owner' and (username = 'boss' or display_name ilike '%ลี%') order by (username = 'boss') desc limit 1;
  if holder is null then raise exception 'ไม่พบเจ้าของชื่อจารย์ลี'; end if;

  for r in select * from public.ledger where id = any(rows_) order by entry_date, created_at loop
    take := least(cash_left, r.amount);
    if take > 0 then
      if take < r.amount then
        -- แถวคาบเส้น: ส่วนเงินสดแยกเป็นแถวใหม่ ส่วนที่เหลือโอน (ยอดรวมเท่าเดิม)
        create temp table t_split on commit drop as select * from public.ledger where id = r.id;
        update t_split set id = gen_random_uuid(), amount = take, channel = 'owner_cash', holder_id = holder, cash_movement_id = null, sheet_synced_at = null;
        insert into public.ledger select * from t_split;
        update public.ledger set amount = r.amount - take, channel = 'transfer' where id = r.id;
      else
        update public.ledger set channel = 'owner_cash', holder_id = holder where id = r.id;
      end if;
      cash_left := cash_left - take;
    else
      update public.ledger set channel = 'transfer' where id = r.id;
    end if;
  end loop;
end $$;

-- ตรวจผล
select entry_date, vendor, amount, channel, holder_id from public.ledger
where direction = 'expense' and (vendor ilike '%lazy%' or description ilike '%lazy%') order by entry_date desc, created_at desc limit 5;
