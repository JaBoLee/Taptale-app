-- 5 ธ.ค. 69: ถังเบียร์สดที่รับเข้าแอปก่อนมี trigger ลงต้นทุน (0021) → ลงรายจ่ายย้อนหลัง รอเจ้าของเลือกว่าจ่ายจากไหน
-- ไม่ลง: ต.ค. (ปิดยอด ต.ค. แล้ว) · Singha 23/11 ×2 (= โอนเบียร์สิงห์ 6,900 มีแล้ว) · LazyBoy พ.ย. (รอบอสยืนยันว่ารวมในที่จ่าย 27/11 32,100 + 14,860 แล้วหรือยัง)
do $$
declare k record; lid uuid;
begin
  for k in select * from public.kegs
    where ledger_id is null and coalesce(cost, 0) > 0
      and received_at >= timestamptz '2026-11-01 00:00+07'
      and brand not in ('Singha', 'LazyBoy')
  loop
    insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, needs_check)
    values ((k.received_at at time zone 'Asia/Bangkok')::date, 'expense', k.cost, 'beer', k.brand,
            k.beer_name || ' ' || k.size_l || ' ล. (' || k.keg_type || ')', 'keg', 'เลือกว่าจ่ายจากไหน')
    returning id into lid;
    update public.kegs set ledger_id = lid where id = k.id;
  end loop;
end $$;
select string_agg(entry_date || ' ' || vendor || ' ' || amount, E'\n' order by entry_date) from public.ledger where source = 'keg';
