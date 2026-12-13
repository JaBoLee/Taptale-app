-- 0031: ใบปิดกะกรอกยอดตามช่องทางชำระ (ตามใบ Handover ของ POS) + ถ่ายรูปได้หลายรูป
-- pay_qr = โอน/QR · pay_cash = เงินสด · pay_card = บัตร (ตัวเลขที่ POS พิมพ์ · ที่กดผิดให้แก้ผ่าน payment_fixes เหมือนเดิม)
alter table public.shift_closes add column if not exists pay_qr numeric(12,2);
alter table public.shift_closes add column if not exists pay_cash numeric(12,2);
alter table public.shift_closes add column if not exists pay_card numeric(12,2);
-- รูปทั้งหมดของใบปิดกะ (photo_path ยังเก็บรูปแรกไว้เหมือนเดิม)
alter table public.shift_closes add column if not exists photo_paths text[] not null default '{}';
-- ใบเสร็จมาหลายใบ/หลายหน้า: รูปแรก = photo_path, รูปที่เหลือ = extra_paths
alter table public.receipts add column if not exists extra_paths text[] not null default '{}';

-- ตั้งแต่ 13 ธ.ค. 2026 ยอดขายมาจากใบปิดกะ (ยอด 3 ช่องทางรวมกัน) แทนข้อมูล POS · ก่อนหน้าใช้ POS เดิม ไม่แตะ
create or replace function public.book_balance(p_date date) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'capital', coalesce((select sum(case kind when 'repay' then -amount when 'owner_out' then -amount else amount end) from capital_moves where move_date <= p_date), 0),
    'pos', coalesce((select sum(received) from pos_bills where business_date <= p_date and business_date < date '2026-12-13'), 0)
         + coalesce((select sum(coalesce(pay_qr, 0) + coalesce(pay_cash, 0) + coalesce(pay_card, 0)) from shift_closes
             where (pay_qr is not null or pay_cash is not null or pay_card is not null)
               and ((closed_at at time zone 'Asia/Bangkok') - interval '6 hours')::date between date '2026-12-13' and p_date), 0),
    'income', coalesce((select sum(amount) from ledger where direction = 'income' and source <> 'pos' and entry_date <= p_date), 0),
    'expense', coalesce((select sum(amount) from ledger where direction = 'expense' and
      case when channel = 'partner' then (reimbursed_at at time zone 'Asia/Bangkok')::date <= p_date
           else coalesce(paid_on, entry_date) <= p_date end), 0)
  )
$$;

-- เลิกเช็ค POS: ปิดหน้าที่ "ตรวจยอด POS / บิลกดผิด" (ไม่ลบ)
update public.duties set active = false where check_kind = 'auto_pos';
