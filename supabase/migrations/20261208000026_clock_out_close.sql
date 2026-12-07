-- ลงเวลาออกตอนปิดกะ: ไม่ตรวจรัศมี GPS (เก็บพิกัดถ้ามี ไม่มีก็ว่าง) — ใช้เฉพาะลงเวลาออก
create or replace function public.clock_out_close(p_lat double precision default null, p_lng double precision default null)
returns public.attendance
language plpgsql security definer set search_path = public as $$
declare
  loc jsonb;
  d numeric;
  inside boolean := false;
  row public.attendance;
begin
  if not public.is_member() then raise exception 'not a member'; end if;
  select * into row from attendance
    where profile_id = auth.uid() and kind = 'out' and at > now() - interval '1 minute'
    order by at desc limit 1;
  if found then return row; end if;
  select value into loc from app_settings where key = 'shop_location';
  if p_lat is not null and p_lng is not null and (loc->>'lat') is not null then
    d := 2 * 6371000 * asin(sqrt(
          power(sin(radians(p_lat - (loc->>'lat')::float8) / 2), 2) +
          cos(radians((loc->>'lat')::float8)) * cos(radians(p_lat)) *
          power(sin(radians(p_lng - (loc->>'lng')::float8) / 2), 2)));
    inside := d <= coalesce((loc->>'radius_m')::numeric, 100);
  end if;
  insert into attendance (profile_id, kind, lat, lng, distance_m, within_radius)
    values (auth.uid(), 'out', p_lat, p_lng, round(d), inside)
    returning * into row;
  return row;
end $$;
grant execute on function public.clock_out_close(double precision, double precision) to authenticated;
