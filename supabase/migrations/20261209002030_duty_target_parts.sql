-- 3.8.0: each one's duty target by task type – his fair share of each duty he can do (solver
-- duty_target_parts), stored beside the target for the soldier's card and the duty-count check.
alter table cycle_credits add column if not exists duty_target_parts jsonb;

CREATE OR REPLACE FUNCTION app.store_cycle_credits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if new.status = 'done' and old.status is distinct from 'done' and new.kind in ('full', 'stability')
     and jsonb_typeof(new.result -> 'credits') = 'array' then
    delete from cycle_credits where cycle_id = new.cycle_id;
    insert into cycle_credits (cycle_id, soldier_id, days, points, duty_target, duty_target_parts)
    select new.cycle_id, s.id, coalesce((c.x ->> 'days')::int, 0), coalesce((c.x ->> 'points')::numeric, 0),
           (new.result -> 'duty_targets' ->> s.id::text)::numeric,
           case when jsonb_typeof(new.result -> 'duty_target_parts' -> s.id::text) = 'object'
                then new.result -> 'duty_target_parts' -> s.id::text end
    from soldiers s
    left join lateral (select x from jsonb_array_elements(new.result -> 'credits') x
                       where (x ->> 'soldier_id')::uuid = s.id limit 1) c on true
    where c.x is not null
       or (jsonb_typeof(new.result -> 'duty_targets') = 'object' and new.result -> 'duty_targets' ? s.id::text);
  end if;
  return new;
end $function$

;
