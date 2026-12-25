-- 0033: ยกเลิกแถวส่วนต่างถังที่ลงซ้ำ (ยอดหลักถูกแก้ตอนจ่ายแล้ว + แก้ราคาถังอีกครั้ง) ต้องไม่ลดราคาถัง
-- ยกเลิก: เก็บทั้งแถว + รายการสินค้า + รายการลิ้นชัก แล้วเอาออกจากบัญชี (สต๊อกที่รับเข้าแล้วไม่เปลี่ยน)
create or replace function public.ledger_cancel(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare o ledger; mv jsonb; ln jsonb; bk jsonb; k uuid; dk numeric := 0; rest numeric; c numeric;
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

  -- แถวส่วนต่างของถัง: ถ้ารายการที่เหลือรวมเท่าราคาถังอยู่แล้ว (แถวนี้ซ้ำ) ไม่ต้องลดราคาถัง
  if k is null and o.keg_id is not null then
    select g.cost, m.amount + coalesce((select sum(x.amount) from ledger x where x.keg_id = g.id and x.id <> o.id), 0)
      into c, rest from kegs g left join ledger m on m.id = g.ledger_id where g.id = o.keg_id;
    dk := case when rest = c then 0 else o.amount end;
  end if;

  insert into ledger_history (ledger_id, action, reason, before, lines, extra)
  values (o.id, 'cancel', btrim(p_reason), to_jsonb(o), ln, jsonb_build_object('movement', mv, 'main_keg', k, 'bank', bk, 'keg_delta', dk));

  -- รายการจากอีเมลธนาคารกลับไปรอยืนยัน
  update bank_txns set status = 'new', ledger_id = null where ledger_id = o.id;
  if k is not null then update kegs set ledger_id = null, ledger_skip = true where id = k;
  else perform keg_cost_shift(o.keg_id, -dk); end if;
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
  else perform keg_cost_shift(o.keg_id, coalesce((h.extra ->> 'keg_delta')::numeric, o.amount)); end if;
  update bank_txns set status = 'posted', ledger_id = o.id
  where status = 'new' and id in (select x::uuid from jsonb_array_elements_text(coalesce(h.extra -> 'bank', '[]')) x);
  update ledger_history set restored_at = now() where id = h.id;
  insert into ledger_history (ledger_id, action, after) values (o.id, 'restore', to_jsonb(o));
end $$;

notify pgrst, 'reload schema';
