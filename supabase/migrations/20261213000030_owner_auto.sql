-- 13 ธ.ค. ลดงานซ้ำ + งานอัตโนมัติของเจ้าของ
-- 1) หน้าที่เจ้าของแบบระบบเช็คเพิ่ม (รายการ "ต้องทำ" ในหน้าวันนี้ย้ายมาเป็นหน้าที่ แสดงเฉพาะคนรับผิดชอบ)
do $$
declare c text;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.duties'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%check_kind%';
  if c is not null then execute format('alter table public.duties drop constraint %I', c); end if;
end $$;
alter table public.duties add constraint duties_check_kind_check check (check_kind in
  ('tick','photo','auto_close','auto_keg','auto_keg_swap','auto_stock','auto_leave','auto_schedule','auto_receipts',
   'auto_users','auto_unpaid','auto_owed','auto_keg_cost','auto_keg_due','auto_pos','auto_dupes','auto_clock','auto_month_report'));

insert into public.duties (title_th, title_en, title_my, for_role, check_kind, sort)
select v.th, v.en, v.my, 'owner', v.k, v.s
from (values
  ('อนุมัติบัญชีผู้ใช้ใหม่', 'Approve new accounts', 'အကောင့်သစ် အတည်ပြုရန်', 'auto_users', 110),
  ('เลือกว่ารายจ่ายจ่ายจากไหน', 'Mark how expenses were paid', 'ကုန်ကျစရိတ် ပေးချေပုံ ရွေးရန်', 'auto_unpaid', 120),
  ('คืนเงินหุ้นส่วนที่สำรองจ่าย', 'Repay partners', 'အစုရှင်ကို ငွေပြန်ပေးရန်', 'auto_owed', 130),
  ('ใส่ราคาถังเบียร์ใหม่', 'Enter price of new kegs', 'ဘီယာစည်အသစ် ဈေးထည့်ရန်', 'auto_keg_cost', 140),
  ('จ่ายค่าเบียร์ที่ใกล้ครบกำหนด', 'Pay beer bills near due date', 'ဘီယာငွေ ပေးရမည့်ရက်နီး', 'auto_keg_due', 150),
  ('ตรวจยอด POS / บิลกดผิด', 'Check POS mismatches', 'POS စာရင်း စစ်ရန်', 'auto_pos', 160),
  ('ตรวจรายจ่ายที่อาจซ้ำ', 'Check possible duplicate expenses', 'ထပ်နေနိုင်သော ကုန်ကျစရိတ် စစ်ရန်', 'auto_dupes', 170),
  ('พนักงานลืมลงเวลาออก', 'Staff forgot to clock out', 'ဝန်ထမ်း အထွက်မှတ်ရန် မေ့', 'auto_clock', 180),
  ('ไฟล์ส่งสำนักบัญชีเดือนก่อน', 'Last month accountant file', 'ပြီးခဲ့သောလ စာရင်းဖိုင်', 'auto_month_report', 190)
) as v(th, en, my, k, s)
where not exists (select 1 from public.duties d where d.check_kind = v.k);

-- 2) รายจ่ายที่อาจซ้ำ: ยอดเท่ากัน วันที่ห่างไม่เกิน 3 วัน (ไม่นับ POS) · กด "คนละรายการ" แล้วไม่ถามอีก
create table if not exists public.dup_ok (
  a uuid not null, b uuid not null,
  decided_by uuid default auth.uid(), decided_at timestamptz not null default now(),
  primary key (a, b)
);
alter table public.dup_ok enable row level security;
drop policy if exists owner_all on public.dup_ok;
create policy owner_all on public.dup_ok for all using (public.is_owner()) with check (public.is_owner());

create or replace function public.possible_dup_expenses(p_days int default 60)
returns table (a uuid, b uuid) language sql stable security invoker set search_path = public as $$
  select x.id, y.id
  from ledger x join ledger y
    on x.id < y.id and x.direction = 'expense' and y.direction = 'expense'
   and abs(x.amount - y.amount) < 0.01
   and abs(coalesce(x.paid_on, x.entry_date) - coalesce(y.paid_on, y.entry_date)) <= 3
  where x.source <> 'pos' and y.source <> 'pos' and x.amount > 0
    and x.entry_date >= current_date - p_days and y.entry_date >= current_date - p_days
    and (x.receipt_id is null or x.receipt_id is distinct from y.receipt_id)
    and (x.cash_movement_id is null or x.cash_movement_id is distinct from y.cash_movement_id)
    and not exists (select 1 from dup_ok d where d.a = x.id and d.b = y.id)
$$;
grant execute on function public.possible_dup_expenses(int) to authenticated;

-- 3) เครดิตค่าเบียร์ (วัน) · ค่าเริ่มต้น 20 วัน · แบรนด์ที่ได้นานกว่าตั้งใน ตั้งค่า
insert into public.app_settings (key, value) values ('keg_credit', '{"default_days":20,"brands":{"LazyBoy":30}}')
on conflict (key) do nothing;

-- 4) บิลประจำ: ถึงวันแล้วยังไม่มีของเดือนนี้ → สร้างรายจ่าย "รอจ่าย" ยอดเท่าครั้งก่อน ให้เจ้าของแก้ยอดจริงตอนจ่าย
create or replace function public.create_recurring_bills() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Bangkok')::date;
  m0 date := date_trunc('month', today)::date;
  n int := 0; r record; last record;
begin
  for r in select * from (values
    ('rent', 5, '%เจ้าของที่%', 'rent'),
    ('elec', 15, '%ไฟฟ้า%', 'utilities'),
    ('water', 15, '%ประปา%', 'utilities'),
    ('net', 15, '%ADVANCED MPAY%', 'utilities')) as b(k, d, pat, cat)
  loop
    continue when extract(day from today) < r.d;
    continue when exists (select 1 from ledger where direction = 'expense' and entry_date >= m0
      and (vendor ilike r.pat or (r.k = 'rent' and category = 'rent')));
    select vendor, amount, invoice_to_hp into last from ledger
     where direction = 'expense' and (vendor ilike r.pat or (r.k = 'rent' and category = 'rent'))
     order by entry_date desc limit 1;
    continue when last is null;
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, invoice_to_hp, needs_check)
    values (today, 'expense', last.amount, r.cat, last.vendor, 'บิลประจำ ' || to_char(today, 'YYYY-MM'), 'manual', last.invoice_to_hp,
            'บิลประจำ: แก้ยอดจริงตอนจ่าย');
    n := n + 1;
  end loop;
  return n;
end $$;

select cron.unschedule('recurring-bills') where exists (select 1 from cron.job where jobname = 'recurring-bills');
select cron.schedule('recurring-bills', '10 23 * * *', 'select public.create_recurring_bills()');  -- 06:10 ไทย
select public.create_recurring_bills();
