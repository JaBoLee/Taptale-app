-- 25 ธ.ค. บอสสั่ง: เติมยอดขายที่ขาดของวันทำการ 12 และ 13 ธ.ค. (รันซ้ำได้ ไม่ลงซ้ำ)
-- 13 ธ.ค.: ใบปิดกะส่งจากฟอร์มเก่า ไม่มียอดแยกช่องทาง · Jo 2,268 = เงินสด 1,650 (ลิ้นชัก 9,870→11,520) + โอน 618 · JC 943 = บัตร (ใบที่ JC ส่งซ้ำ 00:47 ปล่อยว่าง ไม่นับ)
-- 12 ธ.ค.: POS ในแอปขาดบิลหลังเที่ยงคืนของกะ JC · ใบ Handover (8 บิล 7,318: โอน 4,918 เงินสด 1,280 บัตร 1,120) − บิลที่มีแล้ว (โอน 2,236)
do $$
declare a numeric; b numeric; n int;
begin
  update shift_closes s set pay_qr = 618, pay_cash = 1650, pay_card = 0 from profiles p
  where p.id = s.profile_id and p.display_name = 'Jo' and s.bill_total = 2268 and s.pay_qr is null and to_char(s.closed_at at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') = '2026-12-13 22:04';
  update shift_closes s set pay_qr = 0, pay_cash = 0, pay_card = 943 from profiles p
  where p.id = s.profile_id and p.display_name = 'JC' and s.bill_total = 943 and s.pay_qr is null and to_char(s.closed_at at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') = '2026-12-14 00:44';

  if not exists (select 1 from pos_bills where receipt_no like 'HANDOVER-20261212-%') then
    select sum(received) into a from pos_bills where business_date = '2026-12-12';
    if a <> 4497 then raise exception 'POS 12 Dec changed: %', a; end if;
    insert into pos_bills (receipt_no, sold_at, business_date, gross, net, received, items, payment, pay_kind) values
      ('HANDOVER-20261212-QR',   '2026-12-13 01:00+07', '2026-12-12', 2682, 2682, 2682, 'เติมจากใบ Handover กะ JC', 'โอน', 'transfer'),
      ('HANDOVER-20261212-CASH', '2026-12-13 01:00+07', '2026-12-12', 1280, 1280, 1280, 'เติมจากใบ Handover กะ JC', 'เงินสด', 'cash'),
      ('HANDOVER-20261212-CARD', '2026-12-13 01:00+07', '2026-12-12', 1120, 1120, 1120, 'เติมจากใบ Handover กะ JC', 'บัตร', 'card');
  end if;

  select sum(received) into a from pos_bills where business_date = '2026-12-12';
  select sum(pay_qr + pay_cash + pay_card), count(pay_qr) into b, n from shift_closes where closed_at >= '2026-12-13 06:00+07' and closed_at < '2026-12-14 06:00+07';
  if a is distinct from 9579 or b is distinct from 3211 or n <> 2 then raise exception 'check failed: % % %', a, b, n; end if;
end $$;
select run_account_sync();
select json_build_object('d12', (select json_object_agg(pay_kind, s) from (select pay_kind, sum(received) s from pos_bills where business_date = '2026-12-12' group by 1) x),
  'd13', (select json_build_object('qr', sum(pay_qr), 'cash', sum(pay_cash), 'card', sum(pay_card)) from shift_closes where closed_at >= '2026-12-13 06:00+07' and closed_at < '2026-12-14 06:00+07'),
  'book', book_balance('2026-12-25')) as result;
