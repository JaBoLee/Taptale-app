-- 0034: อ่านอีเมลธนาคารเองทุกวัน 04:00 (ไทย) + เลขบัญชีห้างที่ถูกต้อง + เก็บเรื่องที่เจ้าของกด "ตรวจแล้ว" ในรายงานเทียบธนาคาร

-- เลขบัญชี KBank ห้าง: 71893 → 71833 (บอสยืนยัน 25 ธ.ค.) · เปลี่ยนเฉพาะชื่อบัญชี ไม่แตะยอด
update public.app_settings set value = replace(value::text, '239-8-71893-2', '239-8-71833-2')::jsonb where key = 'money_accounts';
update public.balance_checks set account = replace(account, '239-8-71893-2', '239-8-71833-2') where account like '%239-8-71893-2%';
update public.bank_txns set acct = replace(acct, '239-8-71893-2', '239-8-71833-2') where acct like '%239-8-71893-2%';

create table if not exists public.recon_ok (
  key text primary key,                    -- in:<เวลา> · close:<id> · led:<id>
  note text,
  by_id uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.recon_ok enable row level security;
drop policy if exists owner_all on public.recon_ok;
create policy owner_all on public.recon_ok for all using (public.is_owner()) with check (public.is_owner());

create or replace function public.run_bank_mail() returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare tok uuid; req bigint;
begin
  delete from public.cron_tokens where created_at < now() - interval '1 hour';
  insert into public.cron_tokens default values returning token into tok;
  select net.http_post(
    url := 'https://ddmltpvqvuvxqcflrrvj.supabase.co/functions/v1/bank-mail',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok::text),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) into req;
  return req;
end $$;
revoke all on function public.run_bank_mail() from public, anon, authenticated;
do $$ begin perform cron.unschedule('bank-mail'); exception when others then null; end $$;
select cron.schedule('bank-mail', '0 21 * * *', 'select public.run_bank_mail()');
notify pgrst, 'reload schema';
