-- 1 ม.ค. 2570 บอสตอบ 5 ข้อ (รันซ้ำได้ · ตรวจยอดท้ายสุด ถ้าไม่ตรงย้อนทั้งหมด)
do $$
declare u uuid; n int; b0 numeric; b1 numeric; m0 numeric; m1 numeric; d0 numeric; d1 numeric; r ledger; x record; a7 uuid; b7 uuid;
begin
  if exists (select 1 from pos_bills where receipt_no = 'CLOSE-2026-12-09') then return; end if;
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into b0 from jsonb_each_text(book_balance('2026-12-31'));
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into d0 from jsonb_each_text(book_balance('2026-12-10'));
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into m0 from jsonb_each_text(book_balance('2026-03-31'));

  -- 1) ปรับยอด +692.05 ซ้ำ → ลงกลับ
  select count(*) into n from capital_moves where move_date = '2026-12-22' and kind = 'adjust' and amount = 692.05;
  if n <> 2 then raise exception '692.05 found %', n; end if;
  insert into capital_moves (move_date, kind, amount, note, created_by) values ('2026-12-22', 'adjust', -692.05, 'ลงกลับ: ปรับยอด +692.05 (17–22 ธ.ค.) ลงซ้ำ 2 ครั้ง', u);

  -- 2) ยอดขาย 9–11 ธ.ค. จากใบปิดกะ (ไม่รู้ช่องทาง → จ่ายผสม รอแบ่ง) · ยอดจริง 10 ธ.ค. เช็คไว้แล้ว จึงหักส่วนของ 9–10 ออกจากยอดปรับ
  insert into pos_bills (receipt_no, sold_at, business_date, gross, net, received, pay_kind, items) values
    ('CLOSE-2026-12-09', '2026-12-09 23:59+07', '2026-12-09', 5793, 5793, 5793, 'mixed', 'ยอดจากใบปิดกะ (ไม่มีข้อมูล POS)'),
    ('CLOSE-2026-12-10', '2026-12-10 23:59+07', '2026-12-10', 3155, 3155, 3155, 'mixed', 'ยอดจากใบปิดกะ (ไม่มีข้อมูล POS)'),
    ('CLOSE-2026-12-11', '2026-12-11 23:59+07', '2026-12-11', 9615, 9615, 9615, 'mixed', 'ใบปิดกะ 12,113 หักบิล POS ที่มีแล้ว 2,498');
  insert into capital_moves (move_date, kind, amount, note, created_by) values ('2026-12-10', 'adjust', -8948, 'ยอดขาย 9–10 ธ.ค. ลงจากใบปิดกะแล้ว (เดิมรวมอยู่ในยอดปรับ 10 ธ.ค.)', u);

  -- 3) 31 ธ.ค. จ่ายเงินสดจากลิ้นชัก
  select id into b7 from ledger where id::text like '614e4052-%' and amount = 100;
  select id into a7 from ledger where id::text like '57beca06-%';
  if a7 is null or b7 is null then raise exception '7-eleven rows'; end if;
  perform ledger_edit(b7, '{"amount":99.75}', 'ยอดตามบิล 99.75 (100 คือเงินที่จ่ายก่อนทอน)');
  insert into dup_ok (a, b, decided_by) values (least(a7, b7), greatest(a7, b7), u) on conflict do nothing;  -- บิลคนละวัน 29 และ 31 ธ.ค.
  n := 0;
  for x in select id from ledger where (id::text like '614e4052-%') or (id::text like 'fe3250f1-%' and amount = 89) or (id::text like '58c280d5-%' and amount = 509) loop
    perform ledger_to_drawer(x.id, '2026-12-31', true); n := n + 1;
  end loop;
  if n <> 3 then raise exception 'drawer rows %', n; end if;

  -- 4) โอน 1,000 = Brainfill กระป๋อง
  update bank_txns set status = 'posted', ledger_id = (select id from ledger where id::text like '53527aa4-%' and amount = 1000)
  where amount = 1000 and status = 'new' and occurred_at >= '2026-12-31';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'bank 1000 rows %', n; end if;

  -- 5) ค่าเช่า มี.ค. + ยอดชดเชยวันเดียวกัน (ยอดคงเหลือไม่เปลี่ยน)
  select * into r from ledger where category = 'rent' and entry_date = '2026-04-05';
  if r.id is null or exists (select 1 from ledger where category = 'rent' and entry_date between '2026-03-01' and '2026-03-31') then raise exception 'rent'; end if;
  insert into ledger (entry_date, direction, amount, category, vendor, description, source, channel, paid_on, invoice_to_hp, entity, created_by)
  values ('2026-03-05', 'expense', 10000, 'rent', r.vendor, 'ค่าเช่า มี.ค. 2569 (ลงย้อนหลัง บอสยืนยัน 1 ม.ค. 2570)', 'manual', coalesce(r.channel, 'transfer'), '2026-03-05', r.invoice_to_hp, r.entity, u);
  insert into capital_moves (move_date, kind, amount, note, created_by) values ('2026-03-05', 'adjust', 10000, 'ชดเชยค่าเช่า มี.ค. ที่ลงย้อนหลัง (ยอดคงเหลือเช็คแล้ว ไม่เปลี่ยน)', u);

  select sum(case key when 'expense' then -value::numeric else value::numeric end) into b1 from jsonb_each_text(book_balance('2026-12-31'));
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into d1 from jsonb_each_text(book_balance('2026-12-10'));
  select sum(case key when 'expense' then -value::numeric else value::numeric end) into m1 from jsonb_each_text(book_balance('2026-03-31'));
  if m1 <> m0 or d1 <> d0 or b1 - b0 <> 9615 - 692.05 - 697.75 then raise exception 'balance mar % dec10 % dec31 %', m1 - m0, d1 - d0, b1 - b0; end if;
end $$;
select json_build_object(
  'bal', (select sum(case key when 'expense' then -value::numeric else value::numeric end) from jsonb_each_text(book_balance('2026-12-31'))),
  'exp', (select sum(amount) from ledger where direction = 'expense' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31'),
  'sales', (select sum(received) from pos_bills where business_date between '2026-01-01' and '2026-12-12')
     + (select sum(coalesce(pay_qr,0)+coalesce(pay_cash,0)+coalesce(pay_card,0)) from shift_closes where ((closed_at at time zone 'Asia/Bangkok') - interval '6 hours')::date between '2026-12-13' and '2026-12-31')
     + (select sum(amount) from ledger where direction = 'income' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31'),
  'drawer', (select json_agg(json_build_array(vendor, description, amount, channel, paid_on)) from ledger where cash_movement_id is not null and entry_date = '2026-12-31'),
  'bank_new', (select count(*) from bank_txns where status = 'new'),
  'rent', (select count(*) from ledger where category = 'rent' and entry_date between '2026-01-01' and '2026-12-31')) as r;
