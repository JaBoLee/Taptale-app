-- 25 ธ.ค. บอสสั่ง: เทียบอีเมล K PLUS (บัญชีห้าง 17–25 ธ.ค.) → ลงรายจ่ายที่ขาด 5 รายการ 16,337.04 + เก็บรายการธนาคาร 9 รายการ (รันซ้ำได้ ต้องรัน 0034 ก่อน)
do $$
declare v_acct text := 'KBank ห้าง 239-8-71833-2'; u uuid; old ledger; n int; s numeric;
begin
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);

  insert into bank_txns (gmail_id, ref_no, acct, occurred_at, amount, payee, balance_after)
  select 'kb:' || v.ref, v.ref, v_acct, v.at::timestamptz, v.amount, v.payee, v.bal from (values
    ('016351071259BOR05294', '2026-12-17 07:12:59+07', 3248.00, 'บริษัท ฟู๊ดดีวา จำกัด', 14534.43),
    ('016351071540170723',   '2026-12-17 07:15:40+07', 535.00, 'บจก.แอดวานซ์ เอ็มเปย์', 13999.43),
    ('016351072252BOR04877', '2026-12-17 07:22:52+07', 8801.04, 'นาย ภูริทัต หาญทวีวงศา', 5198.39),
    ('016354150141BPP09343', '2026-12-20 15:01:41+07', 1000.00, 'นางสาว อัฏฐญา เจียรกุล', 17051.09),
    ('016357010127BQR05113', '2026-12-23 01:01:27+07', 1380.00, 'บริษัท ซีพี แอ็กซ์ตร้า จำกัด (มหาชน)', 21762.09),
    ('016357084838ATF06827', '2026-12-23 08:48:38+07', 456.00, 'บจก. เบคบิลเลียน', 29064.44),
    ('016357144904APP02153', '2026-12-23 14:49:04+07', 340.00, 'นาย จิรายุ สุขีพจน์', 28864.44),
    ('016358105618BTF03192', '2026-12-24 10:56:18+07', 4156.00, 'บจก. ดื่มได้ดื่มดีย์', 26292.44),
    ('016359082524APP11174', '2026-12-25 08:25:24+07', 1000.00, 'น.ส. แก้วกาญจน์ ศิริอารมย์', 26061.44)
  ) v(ref, at, amount, payee, bal) where not exists (select 1 from bank_txns b where b.ref_no = v.ref);

  insert into ledger (entry_date, paid_on, direction, amount, category, vendor, description, doc_no, source, channel, needs_check)
  select v.d::date, v.d::date, 'expense', v.amount, v.cat, v.vendor, v.descr, v.ref, 'manual', 'transfer', v.chk from (values
    ('2026-12-17', 8801.04, 'utilities', 'การไฟฟ้านครหลวง', 'ค่าไฟ · โอนคืนอิ้วที่จ่ายไปก่อน (อีเมลธนาคาร)', '016351072252BOR04877', null),
    ('2026-12-20', 1000.00, 'wages', 'อัฏฐญา เจียรกุล (นักดนตรี)', 'นักดนตรี (อีเมลธนาคาร)', '016354150141BPP09343', null),
    ('2026-12-23', 1380.00, 'food', 'Makro', 'จากอีเมลธนาคาร', '016357010127BQR05113', 'ยังไม่มีใบเสร็จ ตรวจหมวดและชื่อบนใบเสร็จ'),
    ('2026-12-24', 4156.00, 'beer', 'บจก. ดื่มได้ดื่มดีย์ (Samata)', 'จากอีเมลธนาคาร', '016358105618BTF03192', 'ยังไม่มีใบเสร็จ ตรวจหมวดและชื่อบนใบเสร็จ'),
    ('2026-12-25', 1000.00, 'wages', 'น.ส. แก้วกาญจน์ ศิริอารมย์ (นักดนตรี)', 'นักดนตรี (อีเมลธนาคาร)', '016359082524APP11174', null)
  ) v(d, amount, cat, vendor, descr, ref, chk) where not exists (select 1 from ledger l where l.doc_no = v.ref);

  -- อัฏฐญา: สลิป 20 ธ.ค. ถูกผูกกับรายการ 6 ธ.ค. → ย้ายสลิปไปรายการใหม่ และคืนวันที่จ่ายเดิม
  select * into old from ledger where id = '0fc6bf9f-f884-45ab-8363-05ace61bd264';
  if old.paid_on = '2026-12-20' then
    perform ledger_edit(old.id, '{"paid_on": "2026-12-06"}', 'สลิป 20 ธ.ค. ผูกผิดรายการ คืนวันที่จ่ายเดิม');
    update ledger set receipt_id = null, evidence_url = null where id = old.id;
    update ledger set receipt_id = old.receipt_id, evidence_url = old.evidence_url where doc_no = '016354150141BPP09343';
  end if;

  update bank_txns b set status = 'posted', ledger_id = l.id from ledger l
  where b.status = 'new' and l.direction = 'expense' and (l.doc_no = b.ref_no
    or (b.ref_no = '016351071259BOR05294' and l.amount = 3248 and l.paid_on = '2026-12-17'));

  select count(*) into n from bank_txns where acct like 'KBank ห้าง%' and status = 'posted' and occurred_at < '2026-12-25 09:00+07';
  select sum(amount) into s from ledger where doc_no in ('016351072252BOR04877', '016354150141BPP09343', '016357010127BQR05113', '016358105618BTF03192', '016359082524APP11174');
  if n <> 9 or s <> 16337.04 then raise exception 'check failed: % %', n, s; end if;
end $$;
select json_build_object('txns', (select count(*) || ' / ' || count(ledger_id) from bank_txns), 'accts', (select value from app_settings where key = 'money_accounts'),
  'checks', (select count(*) from balance_checks where account like '%71833%'), 'old', (select count(*) from balance_checks where account like '%71893%'),
  'att', (select json_agg(json_build_array(entry_date, paid_on, amount, evidence_url is not null) order by entry_date, amount) from ledger where vendor like 'อัฏฐญา%'),
  'cron', (select schedule from cron.job where jobname = 'bank-mail'), 'book', book_balance('2026-12-25')) as result;
