-- 1 ธ.ค. 69: บอสสั่งปรับยอด ต.ค. ให้ตรงยอดจริง
-- ยอดจริงสิ้น ต.ค. = KBank ห้าง 37,748.07 + SCB วิชัย 37,559.55 + KBank วิชัย 4,589.59 + SCB ภูริทัต 3,847.95 (ประมาณ ไม่มี statement ต.ค.)
--                  + ลิ้นชัก 4,821 + อิ้วถือ 17,000 = 105,566.16 · ตามบัญชี 112,707.17 → ปรับ −7,141.01
-- ส่วนต่าง ≈ บัตรยังไม่เข้า 5,525.01 + หาไม่เจอ ~1,616
insert into public.balance_checks (check_date, account, amount, note)
select '2026-10-31', 'SCB ภูริทัต 248-264271-3', 3847.95, 'ประมาณ (ไม่มี statement ต.ค.)'
where not exists (select 1 from public.balance_checks where check_date = '2026-10-31' and account = 'SCB ภูริทัต 248-264271-3');

insert into public.capital_moves (move_date, kind, amount, person, note, source)
select '2026-10-31', 'adjust', -7141.01, null, 'ปรับยอด ต.ค. ให้ตรงยอดจริง 105,566.16 (บอสสั่ง 1 ธ.ค.) · บัตรยังไม่เข้า ~5,525 + หาไม่เจอ ~1,616', 'import'
where not exists (select 1 from public.capital_moves where move_date = '2026-10-31' and kind = 'adjust' and amount = -7141.01);

select (b->>'capital')::numeric + (b->>'pos')::numeric + (b->>'income')::numeric - (b->>'expense')::numeric as oct_end
from (select public.book_balance('2026-10-31') b) x;
