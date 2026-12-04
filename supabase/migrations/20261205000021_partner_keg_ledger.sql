-- 0021 (5 ธ.ค. 69): ออกแบบหน้าใหม่
-- 1) หุ้นส่วนจ่ายก่อน (channel 'partner', holder_id = คนจ่าย) → ค้างคืน จนเจ้าของกด "คืนแล้ว" (reimbursed_at)
--    ยอดเงินตามบัญชีนับรายจ่ายนี้ตอนคืนเงิน (เงินร้านออกจริงตอนนั้น)
-- 2) รับถังเบียร์ที่มีต้นทุน → ลงรายจ่ายให้อัตโนมัติ (source 'keg') รอเจ้าของเลือกว่าจ่ายจากไหน
--    แก้ต้นทุนทีหลัง → ลงแถวส่วนต่าง (ไม่แก้ยอดเดิม)

alter table public.ledger drop constraint if exists ledger_channel_check;
alter table public.ledger add constraint ledger_channel_check check (channel in ('cash', 'transfer', 'owner_cash', 'card', 'partner'));
alter table public.ledger drop constraint if exists ledger_source_check;
alter table public.ledger add constraint ledger_source_check check (source in ('receipt', 'manual', 'pos', 'keg_sale', 'cash_drawer', 'import', 'keg'));
alter table public.ledger add column if not exists reimbursed_at timestamptz;
alter table public.ledger add column if not exists reimbursed_by uuid references public.profiles(id);
alter table public.ledger add column if not exists reimbursed_channel text check (reimbursed_channel in ('transfer', 'cash', 'owner_cash'));

create or replace function public.book_balance(p_date date) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'capital', coalesce((select sum(case kind when 'repay' then -amount when 'owner_out' then -amount else amount end) from capital_moves where move_date <= p_date), 0),
    'pos', coalesce((select sum(received) from pos_bills where business_date <= p_date), 0),
    'income', coalesce((select sum(amount) from ledger where direction = 'income' and source <> 'pos' and entry_date <= p_date), 0),
    'expense', coalesce((select sum(amount) from ledger where direction = 'expense' and entry_date <= p_date
      and (channel is distinct from 'partner' or (reimbursed_at at time zone 'Asia/Bangkok')::date <= p_date)), 0)
  )
$$;

alter table public.kegs add column if not exists ledger_id uuid references public.ledger(id);

create or replace function public.keg_cost_to_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
declare lid uuid;
begin
  if coalesce(new.cost, 0) <= 0 or new.received_at < timestamptz '2026-12-05 00:00+07' then return new; end if;
  if new.ledger_id is null then
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((new.received_at at time zone 'Asia/Bangkok')::date, 'expense', new.cost, 'beer', new.brand,
            new.beer_name || ' ' || new.size_l || ' ล. (' || new.keg_type || ')', 'keg', 'เลือกว่าจ่ายจากไหน')
    returning id into lid;
    new.ledger_id := lid;
  elsif tg_op = 'UPDATE' and new.cost is distinct from old.cost and coalesce(old.cost, 0) > 0 then
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((now() at time zone 'Asia/Bangkok')::date, 'expense', new.cost - old.cost, 'beer', new.brand,
            'ส่วนต่างต้นทุนถัง ' || new.beer_name || ' (' || old.cost || ' → ' || new.cost || ')', 'keg', 'เลือกว่าจ่ายจากไหน');
  end if;
  return new;
end $$;
drop trigger if exists keg_cost_to_ledger on public.kegs;
create trigger keg_cost_to_ledger before insert or update of cost on public.kegs
  for each row execute function public.keg_cost_to_ledger();
