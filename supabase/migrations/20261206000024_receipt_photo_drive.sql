-- รูปใบเสร็จเก็บถาวรที่ Google Drive · Supabase เก็บแค่ช่วงรอยืนยัน (ประหยัดพื้นที่ 1 GB)
alter table public.receipts alter column photo_path drop not null;
