-- 0035: เจ้าของเลือก "เงินในลิ้นชัก" ให้รายจ่ายที่ลงไว้แล้วได้ → สร้างรายการลิ้นชักผูกกับรายจ่ายเดิม (ไม่เกิดรายจ่ายซ้ำ)
-- ถ้าพนักงานลงจากลิ้นชักยอดเดียวกันไว้แล้ว (±2 วัน) จะหยุดด้วย drawer_exists จนกว่าจะยืนยันว่าคนละรายการ (p_force)
create or replace function public.ledger_to_drawer(p_id uuid, p_date date default null, p_force boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare o ledger; n ledger; mid uuid := gen_random_uuid(); d date; ln jsonb;
begin
  if not coalesce(is_owner(), false) then raise exception 'not_owner'; end if;
  select * into o from ledger where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if o.source = 'pos' then raise exception 'pos_locked'; end if;
  if o.direction <> 'expense' or o.amount <= 0 then raise exception 'bad_value'; end if;
  if o.cash_movement_id is not null then return; end if;   -- ผูกลิ้นชักอยู่แล้ว กดซ้ำไม่มีผล
  d := coalesce(p_date, o.paid_on, o.entry_date);
  if d > (now() at time zone 'Asia/Bangkok')::date then raise exception 'bad_value'; end if;
  if not p_force and exists (select 1 from ledger x where x.id <> o.id and x.cash_movement_id is not null
      and x.direction = 'expense' and abs(x.amount - o.amount) < 0.01 and abs(x.entry_date - d) <= 2) then
    raise exception 'drawer_exists';
  end if;

  -- เวลาเที่ยงของวันที่จ่าย (ไม่เกินตอนนี้) เพื่อให้ตกอยู่ในกะของวันนั้น
  insert into cash_movements (id, direction, amount, reason, note, receipt_id, created_by, created_at)
  values (mid, 'out', o.amount, case o.category when 'food' then 'fresh_food' when 'transport' then 'delivery' else 'other' end,
          coalesce(nullif(o.vendor, ''), o.description), o.receipt_id, auth.uid(), least(now(), (d + time '12:00') at time zone 'Asia/Bangkok'));
  delete from ledger where cash_movement_id = mid;           -- แถวที่ trigger เพิ่งสร้าง ใช้แถวเดิมแทน

  select coalesce(jsonb_agg(to_jsonb(l) order by l.sort), '[]') into ln from ledger_lines l
  where l.ledger_id = o.id or l.receipt_id = o.receipt_id;
  update ledger set channel = 'cash', holder_id = null, paid_on = d, cash_movement_id = mid, needs_check = null,
    reimbursed_at = null, reimbursed_by = null, reimbursed_channel = null
  where id = o.id returning * into n;
  insert into ledger_history (ledger_id, action, reason, before, after, lines)
  values (o.id, 'edit', 'จ่ายจากเงินในลิ้นชัก', to_jsonb(o), to_jsonb(n), ln);
end $$;
revoke all on function public.ledger_to_drawer(uuid, date, boolean) from public, anon;
grant execute on function public.ledger_to_drawer(uuid, date, boolean) to authenticated;
notify pgrst, 'reload schema';
