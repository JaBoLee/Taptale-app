-- 0019: บิลที่พนักงานกดวิธีชำระผิดใน POS → แก้ช่องทางของบิลนั้นในข้อมูล POS (ผ่าน pos_bills.split)
-- receipt_no = บิล POS ที่จับคู่ได้ · applied_at = เวลาที่แก้ (ระบบจับคู่เองตอนดึง POS หรือเจ้าของเลือกเอง)
alter table public.payment_fixes add column if not exists receipt_no text;
alter table public.payment_fixes add column if not exists applied_at timestamptz;
alter table public.payment_fixes add column if not exists applied_by text; -- 'auto' หรือ id เจ้าของ
create index if not exists payment_fixes_open_idx on public.payment_fixes (work_date) where applied_at is null;
