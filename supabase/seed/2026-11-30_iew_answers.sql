-- 30 พ.ย. 69: คำตอบของอิ้วจากภาพ "เงินออกที่ยังไม่รู้ว่าใช้ทำอะไร" (อิ้ว = ภูริทัต)
-- ส.ค./ก.ย. ยอดสิ้นเดือนยึดยอดจริงแล้ว → ลงปรับยอดชดเชยเท่ากัน · ต.ค. ไม่ปรับ (บอสสั่ง)
-- ไม่ลง: 15/10 598 และ 26/10 110 (ใช้บัญชีผิด โอนคืนแล้ว) · 29/10 1,030 (คืนลูกค้าที่โอนซ้ำ)
-- ข้อที่อิ้วไม่รู้/เว้นว่าง → หมวด อื่น ๆ (บอสสั่ง): 15/08 796, 10/09 2,477, 13/10 200, 22/10 710, 23/10 30
insert into public.ledger (entry_date, direction, amount, category, vendor, description, source, channel, entity, invoice_to_hp, needs_check)
select v.d::date, v.dir, v.a, v.c, v.v, v.t, 'import', 'transfer', v.e, false, v.n
from (values
 ('2026-08-09', 'expense', 7107.50, 'other', 'PromptPay x5465', 'อิ้ว: คืนเงินตามบิล (statement SCB ภูริทัต)', 'iew', 'บิลอะไร? ถ้าบิลอยู่ในบัญชีแล้วจะซ้ำ'),
 ('2026-08-11', 'expense', 355.00, 'transport', 'PromptPay x7382', 'ค่าส่งคืนถังสิงห์', 'iew', null),
 ('2026-08-15', 'expense', 796.00, 'other', 'ภูริทัต (KBank X3472)', 'โอนเข้าบัญชีส่วนตัวอิ้ว · อิ้วไม่พบสลิป', 'iew', 'ไม่ทราบรายการ'),
 ('2026-08-23', 'expense', 888.00, 'fees', 'SCB (เคาน์เตอร์ ONE BANGKOK)', 'เงินฝากเปิดบัญชี หสม. SCB (บัญชีใช้ไม่ได้) · ถ้าปิดบัญชีได้เงินคืน ให้ลงรายรับคืน', 'iew', null),
 ('2026-09-05', 'expense', 9456.08, 'beer', 'บจก. เบียร์วานา (Beervana)', 'อิ้ว: ค่าเบียร์ Beervana (โอนจาก KBank วิชัย เข้า SCB อิ้ว X0707)', 'iew', 'ตรวจว่าไม่ซ้ำกับใบกำกับเบียร์วานาที่ลงไว้แล้ว'),
 ('2026-09-10', 'expense', 2477.00, 'other', 'ภูริทัต (UOB X6858)', 'โอนเข้าบัญชีส่วนตัวอิ้ว · อิ้วยังไม่ทราบ', 'iew', 'ไม่ทราบรายการ'),
 ('2026-09-10', 'income', -620.00, 'sales', 'PromptPay พีรพ สุภาพกุล', 'คืนเงินลูกค้า', 'iew', null),
 ('2026-10-05', 'income', 3450.00, 'sales', 'เจ๊ปี (ผ่านบัญชีอิ้ว KBank X3472)', 'ข้าวมันไก่ 50 กล่อง เจ๊ปี', 'hp', null),
 ('2026-10-26', 'expense', 287.00, 'other', 'สุดารัตน์ (SCB X5506)', 'คืนเงินโบ', 'hp', 'คืนค่าอะไร?'),
 ('2026-10-13', 'expense', 200.00, 'other', 'PromptPay ประนอม อินทรสิงห์', 'อิ้วไม่ได้ระบุ (KBank ห้าง)', 'hp', 'ไม่ทราบรายการ'),
 ('2026-10-22', 'expense', 710.00, 'other', 'ชำระ เปี่ยมศักดิ์99', 'อิ้วเขียนว่า ''ค่าจ ผ.'' อ่านไม่ออก (KBank ห้าง)', 'hp', 'ไม่ทราบรายการ'),
 ('2026-10-23', 'expense', 30.00, 'other', 'วนิชา แยมเม…', 'อิ้วไม่ได้ระบุ (KBank ห้าง)', 'hp', 'ไม่ทราบรายการ')
) v(d, dir, a, c, v, t, e, n)
where not exists (select 1 from public.ledger l where l.entry_date = v.d::date and l.amount = v.a and l.source = 'import' and l.vendor = v.v);

insert into public.capital_moves (move_date, kind, amount, person, note, source)
select v.d::date, v.k, v.a, v.p, v.t, 'import' from (values
 ('2026-08-31', 'adjust', 9146.50, null, 'ชดเชยรายการที่อิ้วตอบ ส.ค. (ยอดสิ้นเดือนยึดยอดจริงเดิม)'),
 ('2026-09-30', 'adjust', 12553.08, null, 'ชดเชยรายการที่อิ้วตอบ ก.ย. (ยอดสิ้นเดือนยึดยอดจริงเดิม)'),
 ('2026-10-02', 'repay', 12468.42, 'อิ้ว (ภูริทัต)', 'คืนเงินอิ้ว (SCB วิชัย → BAY X6986)')) v(d, k, a, p, t)
where not exists (select 1 from public.capital_moves c where c.move_date = v.d::date and c.amount = v.a and c.kind = v.k);

select (b->>'capital')::numeric + (b->>'pos')::numeric + (b->>'income')::numeric - (b->>'expense')::numeric as oct_end
from (select public.book_balance('2026-10-31') b) x;
