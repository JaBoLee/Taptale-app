-- 0023 (6 ธ.ค. 69): โฟลเดอร์บิลใน Google Drive → AI อ่าน (Edge Function receipt-inbox) → รอเจ้าของยืนยันในบัญชี
-- โฟลเดอร์ "บิลรอลงบัญชี" (บอส/หุ้นส่วนโยนรูปเข้า) → อ่านแล้วย้ายไป "บิลลงบัญชีแล้ว" · รูปจากแอปพนักงานส่งเข้า "บิลลงบัญชีแล้ว" ตรง
alter table public.receipts drop constraint if exists receipts_kind_check;
alter table public.receipts add constraint receipts_kind_check check (kind in ('photo', 'goods', 'cash', 'inbox'));
alter table public.receipts add column if not exists drive_file_id text;
create unique index if not exists receipts_drive_file_id on public.receipts (drive_file_id) where drive_file_id is not null;

-- รหัสสินค้าของร้าน (Makro/GO ฯลฯ) → ชื่อที่ยืนยันแล้ว · เรียนรู้ตอนเจ้าของกดยืนยันบิลที่ AI อ่าน
create table if not exists public.sku_map (
  vendor_key text not null,
  code text not null,
  name text not null,
  item_id uuid references public.items(id) on delete set null,
  last_price numeric(12,2),
  updated_at timestamptz not null default now(),
  primary key (vendor_key, code)
);
alter table public.sku_map enable row level security;
drop policy if exists owner_all on public.sku_map;
create policy owner_all on public.sku_map for all using (public.is_owner()) with check (public.is_owner());

-- รันวันละครั้ง 04:30 เวลาไทย (ก่อนซิงก์ชีทบัญชี 05:00)
create or replace function public.run_receipt_inbox() returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare tok uuid; req bigint;
begin
  delete from public.cron_tokens where created_at < now() - interval '1 hour';
  insert into public.cron_tokens default values returning token into tok;
  select net.http_post(
    url := 'https://ddmltpvqvuvxqcflrrvj.supabase.co/functions/v1/receipt-inbox',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok::text),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  ) into req;
  return req;
end $$;
revoke all on function public.run_receipt_inbox() from public, anon, authenticated;

do $$ begin perform cron.unschedule('receipt-inbox'); exception when others then null; end $$;
select cron.schedule('receipt-inbox', '30 21 * * *', 'select public.run_receipt_inbox()');
