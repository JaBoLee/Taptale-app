-- รายจ่ายจากอีเมลแจ้งเตือนธนาคาร (เฉพาะบัญชีร้าน) · เจ้าของกดดึงจากแอป (Gmail อ่านอย่างเดียว) → รอยืนยัน → ลง ledger
-- ห้ามเก็บรายการของบัญชีที่ไม่ใช่บัญชีร้านเด็ดขาด (กรองก่อนบันทึกที่ฝั่งแอป)
create table if not exists public.bank_txns (
  id uuid primary key default gen_random_uuid(),
  gmail_id text not null unique,
  ref_no text,
  acct text not null,                       -- ชื่อบัญชีตาม app_settings.money_accounts
  occurred_at timestamptz not null,
  kind text not null default 'out' check (kind in ('out', 'in')),
  amount numeric(12,2) not null,
  fee numeric(12,2) not null default 0,
  payee text,
  balance_after numeric(12,2),              -- "ยอดถอนได้" ในอีเมล
  status text not null default 'new' check (status in ('new', 'posted', 'ignored')),
  ledger_id uuid references public.ledger(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists bank_txns_ref_uq on public.bank_txns (acct, ref_no) where ref_no is not null;
create index if not exists bank_txns_acct_time on public.bank_txns (acct, occurred_at);
alter table public.bank_txns enable row level security;
drop policy if exists owner_all on public.bank_txns;
create policy owner_all on public.bank_txns for all using (public.is_owner()) with check (public.is_owner());

-- Google OAuth Client ID (สาธารณะ ไม่ใช่ความลับ) ใส่ค่าทีหลังด้วย update
insert into public.app_settings (key, value) values ('bank_mail', '{"client_id": ""}'::jsonb) on conflict (key) do nothing;
