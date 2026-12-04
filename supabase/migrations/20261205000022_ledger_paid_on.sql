-- 0022 (5 ธ.ค. 69): วันที่จ่ายเงินจริง แยกจากวันที่ของมา (entry_date)
-- ยอดเงินคงเหลือตามบัญชีหักรายจ่ายตามวันที่จ่ายจริง (paid_on) ถ้าไม่มีใช้ entry_date · หุ้นส่วนสำรองจ่าย = วันที่ร้านคืนเงิน
alter table public.ledger add column if not exists paid_on date;

create or replace function public.book_balance(p_date date) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'capital', coalesce((select sum(case kind when 'repay' then -amount when 'owner_out' then -amount else amount end) from capital_moves where move_date <= p_date), 0),
    'pos', coalesce((select sum(received) from pos_bills where business_date <= p_date), 0),
    'income', coalesce((select sum(amount) from ledger where direction = 'income' and source <> 'pos' and entry_date <= p_date), 0),
    'expense', coalesce((select sum(amount) from ledger where direction = 'expense' and
      case when channel = 'partner' then (reimbursed_at at time zone 'Asia/Bangkok')::date <= p_date
           else coalesce(paid_on, entry_date) <= p_date end), 0)
  )
$$;
