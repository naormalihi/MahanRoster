-- 2.89.0: the call-up flag is never null (a published cycle with no published_at made it null, and the insert failed).
CREATE OR REPLACE FUNCTION app.call_up_by_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  sl slots;
  c cycles;
  binding constant assignment_status[] := array['assigned', 'reserve_activated', 'done']::assignment_status[];
  was boolean := case when tg_op = 'UPDATE' then old.is_surprise else false end;
  now_flag boolean;
  m numeric;
begin
  if tg_op = 'UPDATE' and new.status = old.status then
    new.is_surprise := old.is_surprise;
    return new;
  end if;
  if new.status <> all (binding) then
    now_flag := false;                                   -- not (or no longer) doing the duty
  elsif tg_op = 'UPDATE' and old.status = any (binding) then
    now_flag := old.is_surprise;                         -- assigned → done and the like: as it was
  elsif tg_op = 'UPDATE' and old.status = 'dropped' then
    now_flag := false;                                   -- given back his own duty: he was planned
  else
    select * into sl from slots where id = new.slot_id;
    select * into c from cycles where id = sl.cycle_id;
    now_flag := c.status = 'published' and c.published_at < now()   -- not the first publication
                and new.source <> 'swap'                                      -- a swap is by choice
                and sl.fixed_points is null and not sl.is_penalty_slot
                and sl.starts_at - now() < make_interval(hours => coalesce((app.setting('surprise_notice_hours') #>> '{}')::int, 72));
    -- a newcomer in his grace period, assigned by hand: a call-up whenever it is done (compensation)
    if not now_flag and new.source = 'manual' and sl.fixed_points is null and not sl.is_penalty_slot then
      now_flag := exists (select 1 from soldiers so where so.id = new.soldier_id and so.unit_join_date is not null
                          and sl.starts_at < (so.unit_join_date + coalesce((app.setting('grace_days') #>> '{}')::int, 0))::timestamptz);
    end if;
  end if;
  now_flag := coalesce(now_flag, false);
  if now_flag is distinct from was then
    m := coalesce((app.setting('surprise_multiplier') #>> '{}')::numeric, 1);
    if m > 0 then
      if now_flag then
        new.points := round(new.points * m, 2);
        new.normalized_points := round(new.normalized_points * m, 2);
      else
        new.points := round(new.points / m, 2);
        new.normalized_points := round(new.normalized_points / m, 2);
      end if;
    end if;
  end if;
  -- a cycle published without a time, or a slot without a start: not a call-up (never null)
  new.is_surprise := coalesce(now_flag, false);
  return new;
end $function$;
