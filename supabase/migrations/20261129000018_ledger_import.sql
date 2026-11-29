-- 0018: นำเข้าบัญชีเก่า (ม.ค.–พ.ย. 69)
-- evidence_url = ลิงก์รูปสลิป/บิลใน Drive · entity = ในนามใคร (ระบุตรงตัว ใช้แทนกฎ) · needs_check = สิ่งที่ต้องตรวจ (เจ้าของกด "ตรวจแล้ว" เพื่อล้าง)
alter table public.ledger add column if not exists evidence_url text;
alter table public.ledger add column if not exists entity text check (entity in ('hp', 'iew'));
alter table public.ledger add column if not exists needs_check text;
alter table public.ledger drop constraint if exists ledger_channel_check;
alter table public.ledger add constraint ledger_channel_check check (channel in ('cash', 'transfer', 'owner_cash', 'card'));
