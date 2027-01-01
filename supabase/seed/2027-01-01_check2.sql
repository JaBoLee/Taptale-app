-- อ่านอย่างเดียว: เจาะรายการที่สงสัย
with l as (select * from ledger where source <> 'pos' and direction = 'expense'),
c as (select *, ((closed_at at time zone 'Asia/Bangkok') - interval '6 hours')::date bd from shift_closes),
t as (select id, left(id::text,8)||' '||entry_date||' p'||coalesce(paid_on::text,'-')||' '||amount||' '||coalesce(vendor,'')||' / '||coalesce(description,'')||' ['||coalesce(category,'')||','||source||','||coalesce(channel,'-')||','||case when receipt_id is null then '' else 'R' end||case when reimbursed_at is null then '' else ' repaid' end||']'||coalesce(' !'||needs_check,'') s, entry_date, amount from l)
select json_build_object(
 'recent', (select json_agg(s order by entry_date, amount) from t where entry_date >= '2026-12-11'),
 'bank', (select json_agg(r) from (select occurred_at at time zone 'Asia/Bangkok' at, kind, amount, payee, status, left(ledger_id::text,8) l, balance_after b from bank_txns order by occurred_at) r),
 'dup_all', (select json_agg(x.s||'  <>  '||y.s) from t x join t y on x.id < y.id and x.amount = y.amount and x.amount >= 100 and abs(x.entry_date - y.entry_date) <= 2 where x.entry_date < '2026-12-11'),
 'dup_ok', (select count(*) from dup_ok),
 'closes', (select json_agg(r) from (select left(id::text,8) id, bd, closed_at at time zone 'Asia/Bangkok' at, bill_total t, pay_qr q, pay_cash c, pay_card k, cash_open o, cash_close x from c where bd >= '2026-12-10' order by closed_at) r),
 'overlap', (select json_agg(r) from (select p.business_date d, sum(p.received) pos, (select json_agg(json_build_array(amount, description, vendor)) from ledger g where g.entry_date = p.business_date and g.direction = 'income' and g.source = 'import') old from pos_bills p group by 1 having exists (select 1 from ledger g where g.entry_date = p.business_date and g.direction = 'income' and g.source = 'import')) r),
 'adjust', (select json_agg(json_build_array(move_date, kind, amount, person, note, source) order by move_date) from capital_moves),
 'unpaid', (select json_agg(s) from t join l using (id) where l.channel is null and l.source <> 'import'),
 'rent_util', (select json_agg(r) from (select to_char(entry_date,'YYYY-MM') m, category, sum(amount) s, count(*) n from l where category in ('rent','utilities','wages') group by 1,2 order by 2,1) r),
 'src', (select json_agg(r) from (select source, channel, count(*) n, sum(amount) s from l group by 1,2) r),
 'b29', book_balance('2026-12-29'),
 'checks', (select json_agg(json_build_array(check_date, account, amount, created_at)) from balance_checks where check_date >= '2026-12-20'),
 'hist', (select json_agg(json_build_array(action, reason, before->>'amount', before->>'vendor', before->>'description', created_at)) from ledger_history where created_at > '2026-12-25 18:00+07')
) r;
