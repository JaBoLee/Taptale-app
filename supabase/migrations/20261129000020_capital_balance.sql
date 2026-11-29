-- 0020: เงินทุน/หนี้ + ตรวจยอดเงินจริง
-- capital_moves = เงินที่ไม่ใช่รายรับ/รายจ่าย: ยอดยกมา, เจ้าของเติมเงิน/ให้ยืม, คืนหนี้, เจ้าของถอน, ปรับยอด
--   amount เป็นบวกเสมอ ยกเว้น adjust (บวก = เพิ่มเงิน, ลบ = ลดเงิน) · ทิศทางตาม kind
-- balance_checks = ยอดเงินจริงที่เจ้าของนับ/ดูจากบัญชี ณ วันที่หนึ่ง แยกบัญชี
create table if not exists public.capital_moves (
  id uuid primary key default gen_random_uuid(),
  move_date date not null,
  kind text not null check (kind in ('opening', 'owner_in', 'repay', 'owner_out', 'adjust')),
  amount numeric(12,2) not null check (kind = 'adjust' or amount > 0),
  person text,
  note text,
  evidence_url text,
  source text not null default 'manual' check (source in ('manual', 'import')),
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists capital_moves_date_idx on public.capital_moves (move_date);

create table if not exists public.balance_checks (
  id uuid primary key default gen_random_uuid(),
  check_date date not null,
  account text not null,
  amount numeric(12,2) not null,
  note text,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists balance_checks_date_idx on public.balance_checks (check_date);

alter table public.capital_moves enable row level security;
alter table public.balance_checks enable row level security;
drop policy if exists owner_all on public.capital_moves;
create policy owner_all on public.capital_moves for all using (public.is_owner()) with check (public.is_owner());
drop policy if exists owner_all on public.balance_checks;
create policy owner_all on public.balance_checks for all using (public.is_owner()) with check (public.is_owner());

-- ยอดเงินตามบัญชี ณ สิ้นวันที่ p_date = เงินทุน/หนี้ + ยอดขาย POS + รายรับอื่น − รายจ่าย
create or replace function public.book_balance(p_date date) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'capital', coalesce((select sum(case kind when 'repay' then -amount when 'owner_out' then -amount else amount end) from capital_moves where move_date <= p_date), 0),
    'pos', coalesce((select sum(received) from pos_bills where business_date <= p_date), 0),
    'income', coalesce((select sum(amount) from ledger where direction = 'income' and source <> 'pos' and entry_date <= p_date), 0),
    'expense', coalesce((select sum(amount) from ledger where direction = 'expense' and entry_date <= p_date), 0)
  )
$$;
grant execute on function public.book_balance(date) to authenticated;

insert into public.app_settings (key, value) values ('money_accounts', '["KBank ห้าง 239-8-71893-2", "KBank วิชัย 237-3-69181-2", "SCB วิชัย 433-234118-4", "SCB ภูริทัต 248-264271-3", "เงินสดในลิ้นชัก", "เงินสดที่เจ้าของถือ"]'::jsonb)
on conflict (key) do nothing;
