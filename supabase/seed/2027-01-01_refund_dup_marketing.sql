-- 1 ม.ค. 2570 บอสสั่ง: นักดนตรี + influencer = การตลาด · ตัดรายการโอนคืนหุ้นส่วนที่ซ้ำกับรายจ่ายจริง (รันซ้ำได้ · ยอดคงเหลือทุกสิ้นเดือนต้องไม่เปลี่ยน)
do $$
declare u uuid; n int; s numeric; x record; before jsonb; after jsonb;
begin
  if exists (select 1 from capital_moves where note like 'ชดเชยรายการซ้ำ 669%') then return; end if;
  select id into u from profiles where username = 'boss';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  select jsonb_agg((select sum(case key when 'expense' then -value::numeric else value::numeric end) from jsonb_each_text(book_balance(d))) order by d)
    into before from unnest(array['2026-04-30','2026-05-31','2026-08-31','2026-11-30','2026-12-31']::date[]) d;

  -- 1) นักดนตรี + influencer → การตลาด
  select count(*), sum(amount) into n, s from ledger where left(id::text, 8) in ('c97636cf','5c8c6141','071d7530','3bcdd0bf','04af3e69','0fc6bf9f','9465926d','cbe5b064','aa82d171','831331bb','a008ce31','c6df7ad0','7b314958','9bb039cb','0c5ec415','abf332a0','5abf8698','49ca69f5','9b395418','ac98156c','1855f868','4abf3a6b','d700a649','c3c31d68','cfaa69b8','c8dd518e','103e05ff','52dc235c','3babe532','c2deac9b','cb161160','e7df274a','93a258b3','7e8fc986','eba61054','e0078f0c') and direction = 'expense' and category in ('wages', 'other');
  if n <> 36 or s <> 53527.0 then raise exception 'marketing rows % %', n, s; end if;
  for x in select id from ledger where left(id::text, 8) in ('c97636cf','5c8c6141','071d7530','3bcdd0bf','04af3e69','0fc6bf9f','9465926d','cbe5b064','aa82d171','831331bb','a008ce31','c6df7ad0','7b314958','9bb039cb','0c5ec415','abf332a0','5abf8698','49ca69f5','9b395418','ac98156c','1855f868','4abf3a6b','d700a649','c3c31d68','cfaa69b8','c8dd518e','103e05ff','52dc235c','3babe532','c2deac9b','cb161160','e7df274a','93a258b3','7e8fc986','eba61054','e0078f0c') loop
    perform ledger_edit(x.id, '{"category":"marketing"}', 'นักดนตรี/influencer = การตลาด (บอสสั่ง 1 ม.ค. 2570)');
  end loop;

  -- 2) โอนคืนอิ้วที่ซ้ำกับบิลจริง: 796 = อุปกรณ์ 5 ส.ค. · 669 = Shopee 446 + MR.DIY 223 (7 พ.ค.)
  if (select count(*) from ledger where left(id::text, 8) = '744f9efa' and amount = 796) <> 1
    or (select sum(amount) from ledger where left(id::text, 8) in ('cd36dd1e', '9166e293')) <> 669 then raise exception 'real bills missing'; end if;
  n := 0;
  for x in select id from ledger where (left(id::text, 8) = 'f24752a6' and amount = 796) or (left(id::text, 8) = 'bbcaf467' and amount = 669) loop
    perform ledger_cancel(x.id, 'โอนคืนคนสำรองจ่าย ซ้ำกับบิลจริงที่ลงไว้แล้ว'); n := n + 1;
  end loop;
  if n <> 2 then raise exception 'refund rows %', n; end if;
  insert into capital_moves (move_date, kind, amount, note, created_by) values
    ('2026-05-05', 'adjust', -669, 'ชดเชยรายการซ้ำ 669 ที่ยกเลิก (ยอดคงเหลือเช็คแล้ว ไม่เปลี่ยน)', u),
    ('2026-08-15', 'adjust', -796, 'ชดเชยรายการซ้ำ 796 ที่ยกเลิก (ยอดคงเหลือเช็คแล้ว ไม่เปลี่ยน)', u);

  select jsonb_agg((select sum(case key when 'expense' then -value::numeric else value::numeric end) from jsonb_each_text(book_balance(d))) order by d)
    into after from unnest(array['2026-04-30','2026-05-31','2026-08-31','2026-11-30','2026-12-31']::date[]) d;
  if before is distinct from after then raise exception 'balance % -> %', before, after; end if;
end $$;
select json_build_object(
  'exp', (select sum(amount) from ledger where direction = 'expense' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31'),
  'cats', (select json_object_agg(category, s) from (select category, sum(amount) s from ledger where direction = 'expense' and source <> 'pos' and entry_date between '2026-01-01' and '2026-12-31' group by 1) q),
  'go_1179', (select json_agg(json_build_array(l.amount, p.display_name, l.reimbursed_at, l.reimbursed_channel)) from ledger l left join profiles p on p.id = l.holder_id where left(l.id::text, 8) = 'a4523740')) as r;
