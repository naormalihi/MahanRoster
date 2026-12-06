-- 3.3.1: "שלא לפי התור" listed duties the engine kept from someone at the load cap (3.2) – he
-- looked free and lowest, but one more duty would put him past the cap. Now one at the cap is not a
-- candidate: the cap is his group's mean duties + load_cap_over, at least load_cap_min, as the
-- engine and the "עומס משימות" check count it. The kept results are dropped: computed again.

create or replace function public.order_inversions(p_cycle uuid, p_slots uuid[] default null)
returns table (slot_id uuid, assignment_id uuid, task_name text, starts_at timestamptz, ends_at timestamptz,
               assigned_id uuid, assigned_total numeric, skipped_id uuid, skipped_total numeric, points numeric)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  a record;
  me numeric;
  pool text;
  best record;
  over numeric := coalesce((app.setting('load_cap_over') #>> '{}')::numeric, 3);
  least_cap numeric := coalesce((app.setting('load_cap_min') #>> '{}')::numeric, 2);
  caps jsonb := '{}';    -- pool → the most duties one may get (3.2), as the engine and the load check
  duties jsonb := '{}';  -- soldier → his duties as performer in the cycle
begin
  perform app.require_staff();
  -- 3.3.1: one at the load cap is not "free" for another duty – the engine held back on purpose
  select coalesce(jsonb_object_agg(d.soldier_id, d.n), '{}') into duties from (
    select a.soldier_id, count(*) as n from assignments a join slots s on s.id = a.slot_id
    where s.cycle_id = p_cycle and s.cancelled_at is null and app.performs(a.role, a.status)
      and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')
    group by a.soldier_id) d;
  if over > 0 then
    select coalesce(jsonb_object_agg(x.pool, greatest(x.mean + over, least_cap)), '{}') into caps from (
      select coalesce(sn.fairness_group, sn.balance_population) as pool,
             avg(coalesce((duties ->> sn.soldier_id::text)::numeric, 0)) as mean
      from cycle_soldier_snapshot sn
      left join cycle_credits cc on cc.cycle_id = p_cycle and cc.soldier_id = sn.soldier_id
      where sn.cycle_id = p_cycle
        and (cc.duty_target is null or cc.duty_target > 0 or (duties ? sn.soldier_id::text))
      group by 1 having count(*) >= 2) x;
  end if;
  for a in
    select x.id as assignment_id, x.soldier_id, x.normalized_points, s.id as slot_id, s.starts_at, s.ends_at,
           coalesce(s.special_name, t.name) as task_name
    from assignments x
    join slots s on s.id = x.slot_id and s.cycle_id = p_cycle and s.cancelled_at is null
    join task_types t on t.id = s.task_type_id
    where app.performs(x.role, x.status) and x.status not in ('dropped', 'cancelled_approved', 'swapped_out')
      and s.ends_at > now() and x.normalized_points > 0
      and (p_slots is null or s.id = any(p_slots))
    order by s.starts_at
  loop
    select coalesce(sn.fairness_group, sn.balance_population) into pool
      from cycle_soldier_snapshot sn where sn.cycle_id = p_cycle and sn.soldier_id = a.soldier_id;
    continue when pool is null;
    best := null;
    with c as (select * from app.slot_candidates_for(a.slot_id, null))
    select (select c2.cycle_points from c c2 where c2.soldier_id = a.soldier_id) as mine,
           o.soldier_id as other, o.cycle_points as other_total
      into best
      from c o
      join cycle_soldier_snapshot sn on sn.cycle_id = p_cycle and sn.soldier_id = o.soldier_id
     where o.soldier_id <> a.soldier_id
       and coalesce(sn.fairness_group, sn.balance_population) = pool
       and cardinality(o.reasons) = 0 and o.conflicts = '[]'::jsonb and o.in_slot is null
       and (caps -> pool is null
            or coalesce((duties ->> o.soldier_id::text)::numeric, 0) + 1 <= (caps ->> pool)::numeric + 1e-9)
     order by o.cycle_points, o.soldier_id
     limit 1;
    continue when best is null or best.other is null;
    me := best.mine;
    if me - best.other_total > a.normalized_points then
      slot_id := a.slot_id; assignment_id := a.assignment_id; task_name := a.task_name;
      starts_at := a.starts_at; ends_at := a.ends_at;
      assigned_id := a.soldier_id; assigned_total := round(me, 2);
      skipped_id := best.other; skipped_total := round(best.other_total, 2); points := round(a.normalized_points, 2);
      return next;
    end if;
  end loop;
end $$;

revoke execute on function public.order_inversions(uuid, uuid[]) from public, anon;
grant execute on function public.order_inversions(uuid, uuid[]) to authenticated;

delete from public.draft_inversion_cache;
