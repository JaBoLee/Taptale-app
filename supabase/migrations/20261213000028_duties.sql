-- หน้าที่ประจำกะ (พนักงาน) และหน้าที่เจ้าของรายคน
-- duties = รายการหน้าที่ที่เจ้าของตั้ง (ไม่ลบ ปิดด้วย active=false)
-- duty_logs = บันทึกการทำแต่ละครั้ง (เพิ่มต่อท้าย)
-- duty_sessions = สรุปผลหน้าที่ตอนพนักงานลงเวลาออก (ใช้ทำรายงาน %)

create table if not exists public.duties (
  id uuid primary key default gen_random_uuid(),
  title_th text not null,
  title_en text,
  title_my text,
  for_role text not null default 'staff' check (for_role in ('staff','owner')),
  shift_codes text[] not null default '{}',          -- พนักงาน: ว่าง = ทุกกะ
  owner_id uuid references public.profiles(id),     -- เจ้าของ: คนรับผิดชอบ
  check_kind text not null default 'tick' check (check_kind in
    ('tick','photo','auto_close','auto_keg','auto_keg_swap','auto_stock','auto_leave','auto_schedule','auto_receipts')),
  required boolean not null default false,          -- พนักงาน: ไม่ครบ = ลงเวลาออกไม่ได้
  weekdays int[] not null default '{}',             -- 0=อา … 6=ส, ว่าง = ทุกวัน
  due_time time,
  allow_na boolean not null default false,          -- มีปุ่ม "วันนี้ไม่มี"
  active boolean not null default true,
  sort int not null default 0,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.duty_logs (
  id uuid primary key default gen_random_uuid(),
  duty_id uuid not null references public.duties(id),
  work_date date not null,                          -- วันทำงาน (ตัดวัน 06:00)
  status text not null default 'done' check (status in ('done','na','cant')),
  reason text,
  photo_path text,
  profile_id uuid not null references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists duty_logs_day on public.duty_logs (work_date, duty_id);

create table if not exists public.duty_sessions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) default auth.uid(),
  in_at timestamptz not null,
  work_date date not null,
  shift_codes text[] not null default '{}',
  items jsonb not null default '[]',                -- [{duty_id,title,required,status: done|na|cant|missed}]
  created_at timestamptz not null default now(),
  unique (profile_id, in_at)
);

-- กะที่ทำในการลงเวลาเข้าครั้งนั้น (ไม่มีตารางกะ หรือควบกะ)
alter table public.attendance add column if not exists shift_codes text[];
-- โน้ตส่งต่อกะ
alter table public.shift_closes add column if not exists handover_note text;

alter table public.duties enable row level security;
alter table public.duty_logs enable row level security;
alter table public.duty_sessions enable row level security;

drop policy if exists owner_all on public.duties;
create policy owner_all on public.duties for all using (public.is_owner()) with check (public.is_owner());
drop policy if exists member_read on public.duties;
create policy member_read on public.duties for select using (public.is_member());

drop policy if exists owner_all on public.duty_logs;
create policy owner_all on public.duty_logs for all using (public.is_owner()) with check (public.is_owner());
drop policy if exists member_read on public.duty_logs;
create policy member_read on public.duty_logs for select using (public.is_member());
drop policy if exists member_insert on public.duty_logs;
create policy member_insert on public.duty_logs for insert with check (public.is_member() and profile_id = auth.uid());

drop policy if exists owner_all on public.duty_sessions;
create policy owner_all on public.duty_sessions for all using (public.is_owner()) with check (public.is_owner());
drop policy if exists own_read on public.duty_sessions;
create policy own_read on public.duty_sessions for select using (profile_id = auth.uid());
drop policy if exists member_insert on public.duty_sessions;
create policy member_insert on public.duty_sessions for insert with check (public.is_member() and profile_id = auth.uid());

-- ตั้งกะของการลงเวลาเข้าครั้งล่าสุดของตัวเอง
create or replace function public.set_my_shifts(p_codes text[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not a member'; end if;
  update attendance set shift_codes = p_codes
  where id = (select id from attendance where profile_id = auth.uid() and kind = 'in'
              and at > now() - interval '20 hours' order by at desc limit 1);
end $$;
grant execute on function public.set_my_shifts(text[]) to authenticated;

-- โน้ตส่งต่อกะล่าสุดจากคนอื่น (พนักงานอ่านใบปิดกะคนอื่นไม่ได้ จึงเปิดเฉพาะโน้ต)
create or replace function public.latest_handover()
returns table (note text, display_name text, closed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.handover_note, p.display_name, s.closed_at
  from shift_closes s join profiles p on p.id = s.profile_id
  where public.is_member() and s.handover_note is not null and s.handover_note <> ''
    and s.profile_id <> auth.uid() and s.closed_at > now() - interval '20 hours'
  order by s.closed_at desc limit 1
$$;
grant execute on function public.latest_handover() to authenticated;

-- หน้าที่ตั้งต้น (เจ้าของแก้ได้ในแอป) · กะ A 09–17, B 17–01 (ปิดร้าน), C 11–19
insert into public.duties (title_th, title_en, title_my, for_role, shift_codes, check_kind, required, allow_na, sort)
select * from (values
  ('ส่งใบปิดกะ', 'Submit shift close', 'အဆိုင်းပိတ်စာရင်း တင်ရန်', 'staff', '{}'::text[], 'auto_close', true, false, 1),
  ('อัปเดตเลขตัวนับเบียร์ทุกหัวจ่าย', 'Update beer counter on every tap', 'ဘီယာခေါင်းတိုင်းရဲ့ ကောင်တာနံပါတ် ထည့်ရန်', 'staff', '{}'::text[], 'auto_keg', true, true, 2),
  ('ถังหมดแล้วกด "เบียร์หมด" และจั้มถังใหม่', 'Mark empty kegs and tap a new one', 'ဘီယာကုန်ရင် "ကုန်ပြီ" နှိပ်ပြီး ပုံးအသစ်တပ်ရန်', 'staff', '{}'::text[], 'auto_keg_swap', true, false, 3),
  ('นับสต๊อก', 'Stock count', 'ကုန်ပစ္စည်း ရေတွက်ရန်', 'staff', '{A}'::text[], 'auto_stock', true, false, 4),
  ('ถ่ายรูปร้านหลังปิด', 'Photo of the shop after closing', 'ဆိုင်ပိတ်ပြီးနောက် ဓာတ်ပုံရိုက်ရန်', 'staff', '{B}'::text[], 'photo', false, false, 5),
  ('อนุมัติการลา', 'Approve leave requests', 'ခွင့်တောင်းခံမှု အတည်ပြုရန်', 'owner', '{}'::text[], 'auto_leave', false, false, 10),
  ('จัดตารางกะสัปดาห์หน้า', 'Publish next week''s schedule', 'နောက်အပတ် အဆိုင်းဇယား ထုတ်ရန်', 'owner', '{}'::text[], 'auto_schedule', false, false, 11),
  ('ตรวจใบเสร็จรอยืนยัน', 'Review pending receipts', 'အတည်ပြုရန် ပြေစာများ စစ်ရန်', 'owner', '{}'::text[], 'auto_receipts', false, false, 12)
) v(a,b,c,d,e,f,g,h,i)
where not exists (select 1 from public.duties);

update public.duties set weekdays = '{5}' where check_kind = 'auto_schedule' and weekdays = '{}';
