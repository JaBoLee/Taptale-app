-- บิล POS จ่ายผสม: นับเป็นเงินสดทั้งบิล (บอสสั่ง 13 ธ.ค.) — ไม่ต้องแบ่งยอดเอง
update public.pos_bills
   set split = jsonb_build_object('cash', received)
 where pay_kind = 'mixed' and split is null;

create or replace function public.pos_mixed_cash() returns trigger
language plpgsql as $$
begin
  if new.pay_kind = 'mixed' and new.split is null then
    new.split := jsonb_build_object('cash', new.received);
  end if;
  return new;
end $$;

drop trigger if exists pos_mixed_cash on public.pos_bills;
create trigger pos_mixed_cash before insert or update on public.pos_bills
  for each row execute function public.pos_mixed_cash();
