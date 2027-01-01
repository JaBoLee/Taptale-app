-- อ่านอย่างเดียว: รายการที่อาจซ้ำ · Makro · สรุปปี 2026 · เงินคงเหลือ (ยอดขายใช้สูตรเดียวกับแดชบอร์ด)
with l as (
  select * from ledger where source <> 'pos'
), y as (select * from l where entry_date between '2026-01-01' and '2026-12-31'),
closes as (
  select c.*, ((closed_at at time zone 'Asia/Bangkok') - interval '6 hours')::date as bd,
    (pay_qr is not null or pay_cash is not null or pay_card is not null) as has_pay from shift_closes c
), sales as (
  select business_date as d, sum(received) as v, 'pos' as src from pos_bills where business_date between '2026-01-01' and '2026-12-12' group by 1
  union all
  select bd, sum(coalesce(pay_qr,0)+coalesce(pay_cash,0)+coalesce(pay_card,0)), 'close' from closes where has_pay and bd between '2026-12-13' and '2026-12-31' group by 1
  union all
  select entry_date, sum(amount), 'old' from y where direction = 'income' and source = 'import' and category = 'sales' group by 1
), prov as (  -- วันที่มีใบปิดกะแต่ไม่มียอดขายจากแหล่งอื่น
  select bd as d, sum(coalesce(bill_total,0)) as v from closes where bd between '2026-01-01' and '2026-12-31'
    and not exists (select 1 from sales s where s.d = closes.bd and s.src <> 'old') group by 1
), months as (
  select to_char(g, 'YYYY-MM') as m from generate_series('2026-01-01'::date, '2026-12-01', interval '1 month') g
), brief as (
  select id, json_build_object('id', left(id::text, 8), 'd', entry_date, 'paid', paid_on, 'amt', amount, 'v', vendor, 'n', description, 'cat', category,
    'src', source, 'ch', channel, 'doc', doc_no, 'rcpt', receipt_id is not null, 'drawer', cash_movement_id is not null, 'chk', needs_check, 'at', created_at) as j from l
)
select json_build_object(
  'dup_recent', (select coalesce(json_agg(json_build_array(a.j, b.j) order by x.entry_date desc), '[]') from l x join l z on x.id < z.id
      and x.direction = 'expense' and z.direction = 'expense' and abs(x.amount - z.amount) <= 1 and x.amount > 0
      and abs(coalesce(x.paid_on, x.entry_date) - coalesce(z.paid_on, z.entry_date)) <= 5
      join brief a on a.id = x.id join brief b on b.id = z.id
      where greatest(x.entry_date, z.entry_date) >= '2026-12-01'
        and not exists (select 1 from dup_ok o where (o.a = x.id and o.b = z.id) or (o.a = z.id and o.b = x.id))),
  'dup_older', (select coalesce(json_agg(r), '[]') from (select entry_date d, amount, vendor, description, count(*) n, string_agg(distinct source, ',') src from y
      where direction = 'expense' and amount > 0 and entry_date < '2026-12-01' group by 1,2,3,4 having count(*) > 1 order by amount * (count(*) - 1) desc limit 40) r),
  'dup_same_receipt', (select coalesce(json_agg(r), '[]') from (select receipt_id, count(*) n, sum(amount) s, min(entry_date) d from l where receipt_id is not null and direction = 'expense' group by 1 having count(*) > 1) r),
  'dup_same_doc', (select coalesce(json_agg(r), '[]') from (select doc_no, vendor, count(*) n, array_agg(amount) a, min(entry_date) d from l where doc_no is not null and doc_no <> '' and direction = 'expense' group by 1,2 having count(*) > 1 order by d desc limit 30) r),
  'sales_days_overlap', (select count(*) from (select d from sales group by d having count(*) > 1) q),
  'makro', (select coalesce(json_agg(b.j order by x.entry_date desc), '[]') from l x join brief b on b.id = x.id where x.entry_date >= '2026-12-15'
      and (x.vendor ~* 'makro|แม็คโคร|แมคโคร|แม็คโค|แอ็กซ์ตร้า' or x.description ~* 'makro|แม็คโคร|แมคโคร' or x.amount in (2635, 888, 1747))),
  'makro_pending', (select coalesce(json_agg(r), '[]') from (select left(id::text, 8) id, created_at, vendor, supplier_hint, amount, status, note from receipts where created_at >= '2026-12-20' and (amount in (2635, 888, 1747) or coalesce(vendor, supplier_hint, '') ~* 'makro|โคร')) r),
  'bank_makro', (select coalesce(json_agg(r), '[]') from (select occurred_at, amount, payee, status, left(ledger_id::text, 8) led from bank_txns where amount in (2635, 888, 1747) or payee ~* 'makro|แอ็กซ์ตร้า') r),
  'pending_receipts', (select count(*) from receipts where status = 'pending'),
  'months', (select json_agg(json_build_object('m', m.m,
      'pos', (select coalesce(sum(v),0) from sales where src = 'pos' and to_char(d,'YYYY-MM') = m.m),
      'close', (select coalesce(sum(v),0) from sales where src = 'close' and to_char(d,'YYYY-MM') = m.m),
      'old', (select coalesce(sum(v),0) from sales where src = 'old' and to_char(d,'YYYY-MM') = m.m),
      'prov', (select coalesce(sum(v),0) from prov where to_char(d,'YYYY-MM') = m.m),
      'other', (select coalesce(sum(amount),0) from y where direction = 'income' and not (source = 'import' and category is not distinct from 'sales') and to_char(entry_date,'YYYY-MM') = m.m),
      'exp', (select coalesce(sum(amount),0) from y where direction = 'expense' and to_char(entry_date,'YYYY-MM') = m.m)) order by m.m) from months m),
  'cats', (select json_agg(r) from (select category, count(*) n, sum(amount) s from y where direction = 'expense' group by 1 order by 3 desc) r),
  'income_cats', (select json_agg(r) from (select category, source, count(*) n, sum(amount) s from y where direction = 'income' group by 1,2 order by 4 desc) r),
  'unpaid', (select json_build_object('n', count(*), 's', coalesce(sum(amount),0)) from y where direction = 'expense' and channel is null),
  'owed_partner', (select json_build_object('n', count(*), 's', coalesce(sum(amount),0)) from l where channel = 'partner' and reimbursed_at is null),
  'bal_1231', book_balance('2026-12-31'), 'bal_0101', book_balance('2027-01-01'), 'bal_2025', book_balance('2025-12-31'),
  'capital', (select json_agg(r) from (select kind, to_char(move_date,'YYYY') y, count(*) n, sum(amount) s from capital_moves group by 1,2 order by 2,1) r),
  'checks', (select json_agg(r) from (select distinct on (account) account, check_date, amount from balance_checks order by account, check_date desc, created_at desc) r),
  'bank_last', (select json_agg(r) from (select distinct on (acct) acct, occurred_at, balance_after from bank_txns where balance_after is not null order by acct, occurred_at desc) r),
  'bank_new', (select count(*) from bank_txns where status = 'new'),
  'drawer', (select json_build_object('at', closed_at, 'cash', cash_close) from shift_closes where cash_close is not null order by closed_at desc limit 1),
  'holders', (select json_agg(json_build_object('n', p.display_name, 'v',
      coalesce((select sum(case direction when 'out' then amount else -amount end) from cash_movements where holder_id = p.id), 0)
      - coalesce((select sum(amount) from ledger where channel = 'owner_cash' and direction = 'expense' and holder_id = p.id), 0)
      + coalesce((select sum(case direction when 'in' then amount else -amount end) from owner_cash_moves where holder_id = p.id), 0))) from profiles p where role = 'owner'),
  'mail', (select value from app_settings where key = 'bank_mail_last')
) as r;
