-- 0032: เจ้าของแก้/ยกเลิก/กู้คืนรายการที่ลงบัญชีแล้ว โดยเก็บค่าเดิมไว้ใน ledger_history ทุกครั้ง (append-only)
-- ยกเลิก = ย้ายแถวทั้งแถวไปเก็บใน ledger_history แล้วเอาออกจาก ledger → ทุกยอด/รายงาน/ชีทไม่นับเอง และกู้คืนได้

create table if not exists public.ledger_history (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null,                 -- ไม่ผูก FK: รายการที่ยกเลิกไม่อยู่ใน ledger แล้ว
  action text not null check (action in ('edit', 'cancel', 'restore')),
  reason text,
  before jsonb,                            -- แถว ledger ก่อนแก้/ก่อนยกเลิก
  after jsonb,                             -- แถว ledger หลังแก้
  lines jsonb not null default '[]',       -- รายการสินค้าก่อนแก้/ก่อนยกเลิก
  extra jsonb not null default '{}',       -- ของที่ผูกอยู่: movement, main_keg, bank
  restored_at timestamptz,                 -- (เฉพาะ cancel) กู้คืนแล้วเมื่อ
  by_id uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists ledger_history_ledger_idx on public.ledger_history (ledger_id, created_at);
alter table public.ledger_history enable row level security;
-- เจ้าของอ่านได้อย่างเดียว · เขียนผ่านฟังก์ชันด้านล่างเท่านั้น
drop policy if exists owner_read on public.ledger_history;
create policy owner_read on public.ledger_history for select using (public.is_owner());

-- ถังเบียร์: แถวส่วนต่างรู้ว่าเป็นของถังไหน · ยกเลิกรายจ่ายของถังแล้วไม่สร้างใหม่เองตอนแก้ข้อมูลถัง
alter table public.ledger add column if not exists keg_id uuid references public.kegs(id) on delete set null;
alter table public.kegs add column if not exists ledger_skip boolean not null default false;

-- แถวส่วนต่างเดิม: ผูกให้เฉพาะที่ชื่อเบียร์ + ราคาใหม่ตรงกับถังเดียวเท่านั้น
update public.ledger l set keg_id = m.keg_id
from (
  select x.id, min(k.id::text)::uuid as keg_id
  from public.ledger x join public.kegs k
    on x.description = 'ส่วนต่างต้นทุนถัง ' || k.beer_name || ' (' || (k.cost - x.amount)::text || ' → ' || k.cost::text || ')'
  where x.source = 'keg' and x.keg_id is null and x.description like 'ส่วนต่างต้นทุนถัง %'
  group by x.id having count(*) = 1
) m where m.id = l.id;

create or replace function public.keg_cost_to_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
declare lid uuid; paid boolean; descr text;
begin
  -- แก้จากหน้าบัญชี (ledger_edit/cancel/restore) → รายการบัญชีถูกแล้ว ไม่ต้องลงซ้ำ
  if coalesce(current_setting('app.keg_from_ledger', true), '') = '1' or new.ledger_skip then return new; end if;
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
  if paid is null then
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
    insert into ledger (entry_date, direction, amount, category, vendor, description, source, needs_check, keg_id)
    values ((now() at time zone 'Asia/Bangkok')::date, 'expense', coalesce(new.cost, 0) - coalesce(old.cost, 0), 'beer', new.brand,
            'ส่วนต่างต้นทุนถัง ' || new.beer_name || ' (' || coalesce(old.cost, 0) || ' → ' || coalesce(new.cost, 0) || ')', 'keg', 'เลือกว่าจ่ายจากไหน', new.id);
  end if;
  return new;
end $$;

-- ปรับราคาถังตามรายการบัญชี โดยไม่ให้ trigger ลงรายจ่ายซ้ำ
create or replace function public.keg_cost_shift(p_keg uuid, p_delta numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_keg is null or coalesce(p_delta, 0) = 0 then return; end if;
  perform set_config('app.keg_from_ledger', '1', true);
  update kegs set cost = greatest(coalesce(cost, 0) + p_delta, 0) where id = p_keg;
  perform set_config('app.keg_from_ledger', '', true);
end $$;
revoke all on function public.keg_cost_shift(uuid, numeric) from public, anon, authenticated;

-- แก้รายการ: p_patch มีเฉพาะช่องที่เปลี่ยน · แก้ยอดต้องมีเหตุผล · p_seen = updated_at ที่หน้าจอเห็น (กันแก้ชนกัน)
create or replace function public.ledger_edit(p_id uuid, p_patch jsonb, p_reason text default null, p_seen timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare o ledger; n ledger; ln jsonb; k uuid;
begin
  if not coalesce(is_owner(), false) then raise exception 'not_owner'; end if;
  select * into o from ledger where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if o.source = 'pos' then raise exception 'pos_locked'; end if;
  if p_seen is not null and o.updated_at is distinct from p_seen then raise exception 'changed'; end if;
  if exists (select 1 from jsonb_object_keys(p_patch) x where x not in
    ('entry_date', 'amount', 'category', 'vendor', 'doc_no', 'description', 'channel', 'holder_id', 'paid_on', 'invoice_to_hp')) then
    raise exception 'bad_field';
  end if;

  n := jsonb_populate_record(o, p_patch);
  if n.amount is null or n.amount = 0 or n.entry_date is null then raise exception 'bad_value'; end if;
  if n.amount <> o.amount and coalesce(btrim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  if o.channel is not null and n.channel is null then raise exception 'bad_value'; end if;
  if n.channel in ('owner_cash', 'partner') and n.holder_id is null then raise exception 'holder_required'; end if;
  if n.channel is null or n.channel not in ('owner_cash', 'partner') then n.holder_id := null; end if;
  if n.channel = 'partner' then n.paid_on := null; end if;
  if o.channel = 'partner' and n.channel is distinct from 'partner' then
    n.reimbursed_at := null; n.reimbursed_by := null; n.reimbursed_channel := null;
  end if;
  if o.channel is null and n.channel is not null then n.needs_check := null; end if;
  if o.entity is not null and o.direction = 'expense' and n.invoice_to_hp is distinct from o.invoice_to_hp then
    n.entity := case when n.invoice_to_hp then 'hp' else 'iew' end;
  end if;

  -- จ่ายจากลิ้นชัก: ช่องทาง/วันที่ ล็อกตามรายการลิ้นชัก · ยอดแก้ที่ลิ้นชักด้วย
  if o.cash_movement_id is not null then
    if n.channel is distinct from o.channel or n.entry_date <> o.entry_date or n.paid_on is distinct from o.paid_on or n.amount < 0 then
      raise exception 'drawer_locked';
    end if;
    if n.amount <> o.amount then update cash_movements set amount = n.amount where id = o.cash_movement_id; end if;
  end if;

  select coalesce(jsonb_agg(to_jsonb(l) order by l.sort), '[]') into ln from ledger_lines l
  where l.ledger_id = o.id or l.cash_movement_id = o.cash_movement_id or l.receipt_id = o.receipt_id;

  update ledger set entry_date = n.entry_date, amount = n.amount, category = n.category, vendor = n.vendor, doc_no = n.doc_no,
    description = n.description, channel = n.channel, holder_id = n.holder_id, paid_on = n.paid_on, invoice_to_hp = n.invoice_to_hp,
    entity = n.entity, needs_check = n.needs_check, reimbursed_at = n.reimbursed_at, reimbursed_by = n.reimbursed_by,
    reimbursed_channel = n.reimbursed_channel
  where id = o.id returning * into n;

  -- ถังเบียร์: ราคาถังขยับตามส่วนที่แก้
  if n.amount <> o.amount then
    select id into k from kegs where ledger_id = o.id limit 1;
    perform keg_cost_shift(coalesce(k, o.keg_id), n.amount - o.amount);
  end if;

  insert into ledger_history (ledger_id, action, reason, before, after, lines)
  values (o.id, 'edit', nullif(btrim(p_reason), ''), to_jsonb(o), to_jsonb(n), ln);
end $$;

-- ยกเลิก: เก็บทั้งแถว + รายการสินค้า + รายการลิ้นชัก แล้วเอาออกจากบัญชี (สต๊อกที่รับเข้าแล้วไม่เปลี่ยน)
create or replace function public.ledger_cancel(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare o ledger; mv jsonb; ln jsonb; bk jsonb; k uuid;
begin
  if not coalesce(is_owner(), false) then raise exception 'not_owner'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  select * into o from ledger where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if o.source = 'pos' then raise exception 'pos_locked'; end if;
  select to_jsonb(m) into mv from cash_movements m where m.id = o.cash_movement_id;
  select coalesce(jsonb_agg(to_jsonb(l) order by l.sort), '[]') into ln from ledger_lines l
  where l.ledger_id = o.id or l.cash_movement_id = o.cash_movement_id;
  select coalesce(jsonb_agg(b.id), '[]') into bk from bank_txns b where b.ledger_id = o.id;
  select id into k from kegs where ledger_id = o.id limit 1;

  insert into ledger_history (ledger_id, action, reason, before, lines, extra)
  values (o.id, 'cancel', btrim(p_reason), to_jsonb(o), ln, jsonb_build_object('movement', mv, 'main_keg', k, 'bank', bk));

  -- รายการจากอีเมลธนาคารกลับไปรอยืนยัน
  update bank_txns set status = 'new', ledger_id = null where ledger_id = o.id;
  if k is not null then update kegs set ledger_id = null, ledger_skip = true where id = k;
  else perform keg_cost_shift(o.keg_id, -o.amount); end if;
  delete from ledger where id = o.id;
  if o.cash_movement_id is not null then delete from cash_movements where id = o.cash_movement_id; end if;
end $$;

create or replace function public.ledger_restore(p_history uuid)
returns void language plpgsql security definer set search_path = public as $$
declare h ledger_history; o ledger; k uuid;
begin
  if not coalesce(is_owner(), false) then raise exception 'not_owner'; end if;
  select * into h from ledger_history where id = p_history and action = 'cancel' for update;
  if not found then raise exception 'not_found'; end if;
  if h.restored_at is not null then raise exception 'changed'; end if;
  o := jsonb_populate_record(null::ledger, h.before);
  if o.receipt_id is not null and not exists (select 1 from receipts where id = o.receipt_id) then o.receipt_id := null; end if;
  if o.keg_id is not null and not exists (select 1 from kegs where id = o.keg_id) then o.keg_id := null; end if;
  if jsonb_typeof(h.extra -> 'movement') = 'object' then
    insert into cash_movements select * from jsonb_populate_record(null::cash_movements, h.extra -> 'movement');
    delete from ledger where cash_movement_id = o.cash_movement_id;  -- แถวที่ trigger เพิ่งสร้าง ใช้แถวเดิมแทน
  end if;
  insert into ledger select o.*;
  -- to_stock = false: ของเข้าสต๊อกไปแล้วตั้งแต่ครั้งแรก
  insert into ledger_lines select * from jsonb_populate_recordset(null::ledger_lines,
    (select coalesce(jsonb_agg(x || '{"to_stock": false}'), '[]') from jsonb_array_elements(h.lines) x));
  k := (h.extra ->> 'main_keg')::uuid;
  if k is not null then update kegs set ledger_id = o.id, ledger_skip = false where id = k and ledger_id is null;
  else perform keg_cost_shift(o.keg_id, o.amount); end if;
  update bank_txns set status = 'posted', ledger_id = o.id
  where status = 'new' and id in (select x::uuid from jsonb_array_elements_text(coalesce(h.extra -> 'bank', '[]')) x);
  update ledger_history set restored_at = now() where id = h.id;
  insert into ledger_history (ledger_id, action, after) values (o.id, 'restore', to_jsonb(o));
end $$;

revoke all on function public.ledger_edit(uuid, jsonb, text, timestamptz), public.ledger_cancel(uuid, text), public.ledger_restore(uuid) from public, anon;
grant execute on function public.ledger_edit(uuid, jsonb, text, timestamptz), public.ledger_cancel(uuid, text), public.ledger_restore(uuid) to authenticated;
notify pgrst, 'reload schema';
