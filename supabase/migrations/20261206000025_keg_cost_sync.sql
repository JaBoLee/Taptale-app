-- แก้ราคาถังในหน้าเบียร์สด → รายจ่ายที่ยังรอเลือกจ่ายจากไหน (ยังไม่จ่าย) เปลี่ยนตามทันที
-- ถ้าจ่ายแล้ว (มี channel) → ลงแถวส่วนต่างเหมือนเดิม (เงินที่จ่ายแล้วไม่เขียนทับ)
create or replace function public.keg_cost_to_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
declare lid uuid; paid boolean; descr text;
begin
  descr := new.beer_name || ' ' || new.size_l || ' ล. (' || new.keg_type || ')';
  if new.ledger_id is null then
    if coalesce(new.cost, 0) <= 0 or new.received_at < timestamptz '2026-12-05 00:00+07' then return new; end if;
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((new.received_at at time zone 'Asia/Bangkok')::date, 'expense', new.cost, 'beer', new.brand, descr, 'keg', 'เลือกว่าจ่ายจากไหน')
    returning id into lid;
    new.ledger_id := lid;
    return new;
  end if;
  if tg_op <> 'UPDATE' then return new; end if;
  select (channel is not null or reimbursed_at is not null) into paid from ledger where id = new.ledger_id;
  if paid is null then -- รายการบัญชีถูกลบไปแล้ว
    new.ledger_id := null; return new;
  end if;
  if not paid then
    if coalesce(new.cost, 0) <= 0 then
      delete from ledger where id = new.ledger_id; new.ledger_id := null;
    else
      update ledger set amount = new.cost, vendor = new.brand, description = descr,
        entry_date = (new.received_at at time zone 'Asia/Bangkok')::date, updated_at = now()
      where id = new.ledger_id;
    end if;
  elsif new.cost is distinct from old.cost then
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((now() at time zone 'Asia/Bangkok')::date, 'expense', coalesce(new.cost, 0) - coalesce(old.cost, 0), 'beer', new.brand,
            'ส่วนต่างต้นทุนถัง ' || new.beer_name || ' (' || coalesce(old.cost, 0) || ' → ' || coalesce(new.cost, 0) || ')', 'keg', 'เลือกว่าจ่ายจากไหน');
  end if;
  return new;
end $$;
drop trigger if exists keg_cost_to_ledger on public.kegs;
create trigger keg_cost_to_ledger before insert or update of cost, brand, beer_name, size_l, keg_type, received_at on public.kegs
  for each row execute function public.keg_cost_to_ledger();

-- ถังที่แก้ราคาไปก่อนหน้า (รายการยังไม่จ่าย) → ให้ยอดตรงราคาปัจจุบัน
update ledger l set amount = k.cost, updated_at = now()
from kegs k where k.ledger_id = l.id and l.channel is null and l.reimbursed_at is null and coalesce(k.cost, 0) > 0 and l.amount <> k.cost;
