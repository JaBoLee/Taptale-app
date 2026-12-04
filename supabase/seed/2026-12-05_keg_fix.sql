-- 5 ธ.ค. 69 (บอสตอบ): Pilot จ่ายแล้ว 11,400 (= รายการ 25/10 ที่ลงชื่อ "K+ Bank") → เอาแถวต้นทุนถัง Pilot 16/11, 24/11 ที่ลงย้อนหลังเมื่อครู่ออก (ซ้ำ)
-- LazyBoy: ถังก่อน 27/11 จ่ายแล้วใน 32,100 · 14,860 = ค่าอุปกรณ์เบียร์ (หมวด equipment อยู่แล้ว) · ถัง Calm 28/11 และ 30/11 ยังไม่ได้จ่าย → ลงรายจ่ายรอจ่าย
update public.ledger set vendor = 'Pilot Brewery', description = coalesce(description, 'ค่าเบียร์สด Pilot (บอสยืนยัน 5 ธ.ค.)')
where id = 'e164db3b-9ea1-49af-894f-d5ae06763160' and vendor = 'K+ Bank';

update public.kegs set ledger_id = null where ledger_id in ('c474b8c2-a228-4771-9adb-b4af3e6f94c8', '8f6fc6d6-1907-4bff-9266-8a0d7fdba1e5');
delete from public.ledger where id in ('c474b8c2-a228-4771-9adb-b4af3e6f94c8', '8f6fc6d6-1907-4bff-9266-8a0d7fdba1e5') and source = 'keg' and channel is null;

do $$
declare k record; lid uuid;
begin
  for k in select * from public.kegs where ledger_id is null and brand = 'LazyBoy' and coalesce(cost, 0) > 0
    and (received_at at time zone 'Asia/Bangkok')::date in ('2026-11-28', '2026-11-30')
  loop
    insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((k.received_at at time zone 'Asia/Bangkok')::date, 'expense', k.cost, 'beer', k.brand,
            k.beer_name || ' ' || k.size_l || ' ล. (' || k.keg_type || ')', 'keg', 'ยังไม่ได้จ่าย LazyBoy — จ่ายแล้วเลือกว่าจ่ายจากไหน')
    returning id into lid;
    update public.kegs set ledger_id = lid where id = k.id;
  end loop;
end $$;
select string_agg(entry_date || ' ' || vendor || ' ' || amount, E'\n' order by entry_date) from public.ledger where source = 'keg';
