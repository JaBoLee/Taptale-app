-- บัญชีใหม่: Sheet "Tap&Tale บัญชี" + ยอดขายจาก POS + แยกผู้เสียภาษี (ห้างหุ้นส่วน hp / อิ้ว iew)

-- 1) รายการบัญชี: ใบเสร็จออกในนามห้าง (รายจ่าย) · เวลาที่ส่งลงชีท · เวลาแก้ล่าสุด
alter table public.ledger add column if not exists invoice_to_hp boolean not null default false;
alter table public.ledger add column if not exists sheet_synced_at timestamptz;
alter table public.ledger add column if not exists updated_at timestamptz not null default now();
alter table public.ledger drop constraint if exists ledger_source_check;
alter table public.ledger add constraint ledger_source_check
  check (source in ('receipt','manual','pos','keg_sale','cash_drawer','import'));
-- เวลาแก้ล่าสุด (ไม่นับการตั้งเวลา "ส่งลงชีทแล้ว" เอง จะได้ไม่วนส่งซ้ำ)
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  if (to_jsonb(new) - 'sheet_synced_at' - 'updated_at') is distinct from (to_jsonb(old) - 'sheet_synced_at' - 'updated_at') then
    new.updated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists ledger_touch on public.ledger;
create trigger ledger_touch before update on public.ledger for each row execute function public.touch_updated_at();
-- จำว่าผู้ขายรายนี้ออกใบเสร็จในนามห้าง (ติ๊กไว้ให้ครั้งหน้า)
alter table public.suppliers add column if not exists invoice_to_hp boolean not null default false;

-- 2) กฎ "รับเงินในนาม": ช่องทาง + วันที่เริ่มใช้ → hp / iew
create table if not exists public.entity_rules (
  id serial primary key,
  channel text not null check (channel in ('transfer','cash','card','other')),
  from_date date not null,
  entity text not null check (entity in ('hp','iew')),
  unique (channel, from_date)
);
alter table public.entity_rules enable row level security;
drop policy if exists owner_all on public.entity_rules;
create policy owner_all on public.entity_rules for all using (public.is_owner()) with check (public.is_owner());
insert into public.entity_rules (channel, from_date, entity) values
  ('transfer', '2000-01-01', 'iew'), ('transfer', '2026-10-03', 'hp'),
  ('cash', '2000-01-01', 'iew'), ('card', '2000-01-01', 'iew'), ('other', '2000-01-01', 'iew')
on conflict (channel, from_date) do nothing;

-- 3) ข้อมูลดิบจาก POS (Claude ของหุ้นส่วนวางลงชีท → แอปดึงมา) กันซ้ำด้วยเลขที่ใบเสร็จ
create table if not exists public.pos_bills (
  receipt_no text primary key,
  order_no text,
  sold_at timestamptz not null,
  business_date date not null,
  sales_channel text,
  gross numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  net numeric(12,2) not null default 0,
  received numeric(12,2) not null default 0,
  tip numeric(12,2) not null default 0,
  service numeric(12,2) not null default 0,
  qty numeric(10,2),
  items text,
  payment text,
  pay_kind text not null default 'other' check (pay_kind in ('transfer','cash','card','mixed','other')),
  split jsonb,              -- บิลจ่ายผสมที่บอสแบ่งแล้ว: {"transfer":x,"cash":y,"card":z}
  imported_at timestamptz not null default now()
);
create index if not exists pos_bills_bdate on public.pos_bills (business_date);
create table if not exists public.pos_items (
  receipt_no text not null,
  line int not null,
  sold_at timestamptz not null,
  business_date date not null,
  name text not null,
  qty numeric(10,2) not null default 0,
  amount numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  primary key (receipt_no, line)
);
create index if not exists pos_items_bdate on public.pos_items (business_date);
-- ชื่อเมนูใน POS → หมวด (เบียร์/อาหาร/เครื่องดื่ม/อื่น ๆ) + ขนาดแก้วเบียร์
create table if not exists public.pos_menu_map (
  pos_key text primary key,              -- ชื่อเมนูตัวพิมพ์เล็ก ช่องว่างเดียว
  category text not null default 'other' check (category in ('beer','food','drink','other')),
  glass_ml int
);
insert into public.pos_menu_map (pos_key, category, glass_ml) values
  ('00 oilyrice (ข้าวมัน)', 'food', null),
  ('01 steamed chicken rice (ข้าวมันไก่ต้ม)', 'food', null),
  ('02 crispy fries chicken rice (ข้าวมันไก่ทอด)', 'food', null),
  ('a01 fried chicken fries', 'food', null),
  ('a02 chicken karaage', 'food', null),
  ('a03 crunchy chicken tendon', 'food', null),
  ('a05 classis french fries', 'food', null),
  ('a08 house mixed nuts', 'food', null),
  ('all day long (s)', 'beer', 250),
  ('all day long(l)', 'beer', 500),
  ('aromatic roast beef', 'food', null),
  ('b01 hot espresso-medium-dark roast', 'drink', null),
  ('b03 hot latte-medium-darkroast', 'drink', null),
  ('b04 iced americano-medium-darkroast', 'drink', null),
  ('b05 iced latte-medium-darkroast', 'drink', null),
  ('b06 es-yen-medium-darkroast', 'drink', null),
  ('bc-yaksa pale ale', 'beer', null),
  ('bc09 regency', 'other', null),
  ('bd01 singha pint', 'beer', 500),
  ('bd01 singha pitcher', 'beer', 1000),
  ('bd04 still alive (l)', 'beer', 500),
  ('bd04 still alive (s)', 'beer', 250),
  ('bd06 chocolate stout (l)', 'beer', 500),
  ('bd06 chocolate stout (s)', 'beer', 250),
  ('badlands:fat joe', 'beer', null),
  ('beef holy basil stir-fry with rice', 'food', null),
  ('calm(l)', 'beer', 500),
  ('calm(s)', 'beer', 250),
  ('classic pink milk', 'drink', null),
  ('coke', 'drink', null),
  ('egg fried', 'food', null),
  ('god''path (s)', 'beer', 250),
  ('god''s path (l)', 'beer', 500),
  ('grilled beef & fried rice', 'food', null),
  ('grilled picanha with thai jaew sauce', 'food', null),
  ('iced clear matcha', 'drink', null),
  ('iced cocoa', 'drink', null),
  ('iced matcha latte', 'drink', null),
  ('kingpin', 'beer', null),
  ('original thai milk tea', 'drink', null),
  ('signature beef burger', 'food', null),
  ('signature wok-tossed basil rice with beef', 'food', null),
  ('soda', 'drink', null),
  ('tonic water', 'drink', null),
  ('wonderland(l)', 'beer', 500),
  ('wonderland(s)', 'beer', 250),
  ('ข้าวกะเพรา + ไข่ดาว (holy basil rice)', 'food', null),
  ('ข้าวต้ม (rice soup)', 'food', null),
  ('ข้าวผัดมันเนื้อ (beef fat fried rice)', 'food', null),
  ('ข้าวมัน (ไก่/เนื้อ) (chicken/beef rice)', 'food', null),
  ('เนื้อทาทากิ (beef tataki)', 'food', null)
on conflict (pos_key) do nothing;
do $$ declare t text; begin
  foreach t in array array['pos_bills','pos_items','pos_menu_map'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_all on public.%I', t);
    execute format('create policy owner_all on public.%I for all using (public.is_owner()) with check (public.is_owner())', t);
  end loop;
end $$;

-- 4) ค่าตั้ง: เวลาซิงก์ (เวลาไทย) · ตัดวันทำการ · ค่าคลาดเคลื่อน POS กับใบปิดกะ
insert into public.app_settings (key, value) values
  ('account_sync', '{"time": "05:00", "cutoff_hour": 6, "tolerance": 100}')
on conflict (key) do nothing;

-- 5) งานตั้งเวลา: เรียก Edge Function account-sync (โทเคนใช้ครั้งเดียว เหมือน google-sync)
create or replace function public.run_account_sync() returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare tok uuid; req bigint;
begin
  delete from public.cron_tokens where created_at < now() - interval '1 hour';
  insert into public.cron_tokens default values returning token into tok;
  select net.http_post(
    url := 'https://ddmltpvqvuvxqcflrrvj.supabase.co/functions/v1/account-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok::text),
    body := jsonb_build_object('mode', 'all'),
    timeout_milliseconds := 150000
  ) into req;
  return req;
end $$;
revoke all on function public.run_account_sync() from public, anon, authenticated;

-- เจ้าของเปลี่ยนเวลาซิงก์ในแอป (HH:MM เวลาไทย) → ตั้ง cron ใหม่
create or replace function public.set_account_sync_time(p_time text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare h int; m int; expr text;
begin
  if not public.is_owner() then raise exception 'forbidden'; end if;
  if p_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'bad_time'; end if;
  h := split_part(p_time, ':', 1)::int; m := split_part(p_time, ':', 2)::int;
  expr := format('%s %s * * *', m, (h + 17) % 24);     -- เวลาไทย −7 ชม. = UTC
  begin perform cron.unschedule('account-sync'); exception when others then null; end;
  perform cron.schedule('account-sync', expr, 'select public.run_account_sync()');
  update public.app_settings set value = jsonb_set(value, '{time}', to_jsonb(lpad(h::text, 2, '0') || ':' || lpad(m::text, 2, '0'))), updated_at = now()
    where key = 'account_sync';
  return expr;
end $$;
revoke all on function public.set_account_sync_time(text) from public, anon;
grant execute on function public.set_account_sync_time(text) to authenticated;

do $$ begin perform cron.unschedule('account-sync'); exception when others then null; end $$;
select cron.schedule('account-sync', '0 22 * * *', 'select public.run_account_sync()');   -- 05:00 เวลาไทย
