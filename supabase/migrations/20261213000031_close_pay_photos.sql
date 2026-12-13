-- 0031: ใบปิดกะกรอกยอดตามช่องทางชำระ (ตามใบ Handover ของ POS) + ถ่ายรูปได้หลายรูป
-- pay_qr = โอน/QR · pay_cash = เงินสด · pay_card = บัตร (ตัวเลขที่ POS พิมพ์ · ที่กดผิดให้แก้ผ่าน payment_fixes เหมือนเดิม)
alter table public.shift_closes add column if not exists pay_qr numeric(12,2);
alter table public.shift_closes add column if not exists pay_cash numeric(12,2);
alter table public.shift_closes add column if not exists pay_card numeric(12,2);
-- รูปทั้งหมดของใบปิดกะ (photo_path ยังเก็บรูปแรกไว้เหมือนเดิม)
alter table public.shift_closes add column if not exists photo_paths text[] not null default '{}';
-- ใบเสร็จมาหลายใบ/หลายหน้า: รูปแรก = photo_path, รูปที่เหลือ = extra_paths
alter table public.receipts add column if not exists extra_paths text[] not null default '{}';
