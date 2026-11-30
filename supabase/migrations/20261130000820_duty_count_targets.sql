-- 2.87.0: the engine balances the number of duties too. Each run gives every soldier a duty-count
-- target for the cycle; it is stored next to his availability credit (a row with 0 credit when he
-- has none), so the draft can show the count against the target.

alter table cycle_credits add column if not exists duty_target numeric(6,2);

create or replace function app.store_cycle_credits() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'done' and old.status is distinct from 'done' and new.kind in ('full', 'stability')
     and jsonb_typeof(new.result -> 'credits') = 'array' then
    delete from cycle_credits where cycle_id = new.cycle_id;
    insert into cycle_credits (cycle_id, soldier_id, days, points, duty_target)
    select new.cycle_id, s.id, coalesce((c.x ->> 'days')::int, 0), coalesce((c.x ->> 'points')::numeric, 0),
           (new.result -> 'duty_targets' ->> s.id::text)::numeric
    from soldiers s
    left join lateral (select x from jsonb_array_elements(new.result -> 'credits') x
                       where (x ->> 'soldier_id')::uuid = s.id limit 1) c on true
    where c.x is not null
       or (jsonb_typeof(new.result -> 'duty_targets') = 'object' and new.result -> 'duty_targets' ? s.id::text);
  end if;
  return new;
end $$;
