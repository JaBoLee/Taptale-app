-- 29 พ.ย. 69: เงินเดือนแคทจ่ายเงินสดทุกครั้ง (บอสยืนยัน) · แคท ≠ JC
-- 1) คืนรายการเงินเดือนแคท ต.ค. 15,000 ที่ตัดออกตอนนำเข้า (เข้าใจผิดว่าซ้ำกับ JC)
insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, needs_check)
select '2026-10-05', 'expense', 15000, 'wages', 'Kat', 'เงินเดือนแคท (จ่ายเงินสด)', 'import', 'cash', 'iew', false, null
where not exists (select 1 from public.ledger where entry_date = '2026-10-05' and direction = 'expense' and amount = 15000 and channel = 'cash' and vendor = 'Kat');

-- 2) เงินเดือนแคท มิ.ย./ก.ค./ส.ค. = เงินสด (ก.ย. ตั้งไว้แล้ว)
update public.ledger set channel = 'cash'
where source = 'import' and direction = 'expense' and amount = 15000 and category = 'wages'
  and entry_date in ('2026-06-06', '2026-07-06', '2026-08-11', '2026-09-05') and channel is distinct from 'cash';

-- 3) ยอดจริงสิ้น ต.ค. จาก statement (บันทึกอย่างเดียว ไม่ปรับยอด — บอสสั่งให้หาสาเหตุก่อน)
insert into public.balance_checks (check_date, account, amount, note)
select v.d::date, v.a, v.n, 'statement ต.ค. (ยังไม่ปรับยอด · SCB ภูริทัต ยังไม่มี statement)'
from (values ('2026-10-31', 'KBank ห้าง 239-8-71893-2', 37748.07),
             ('2026-10-31', 'KBank วิชัย 237-3-69181-2', 4589.59),
             ('2026-10-31', 'SCB วิชัย 433-234118-4', 37559.55)) v(d, a, n)
where not exists (select 1 from public.balance_checks b where b.check_date = v.d::date and b.account = v.a);

select public.book_balance('2026-10-31') as oct_end,
  (select count(*) from public.ledger where amount = 15000 and channel = 'cash' and category = 'wages' and entry_date in ('2026-06-06','2026-07-06','2026-08-11','2026-09-05','2026-10-05')) as kat_cash_rows;
