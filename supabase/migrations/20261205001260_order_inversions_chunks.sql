-- 3.2.4: "איזון" waited on order_inversions – a full eligibility list per duty, past the request's time
-- limit on a full cycle (and then counted as no problem). The screen now asks in parts – a list of slots
-- each time – as it does for "שיבוצים שכבר לא חוקיים" (3.2.3). Without p_slots: the whole cycle.
drop function if exists public.order_inversions(uuid);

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
begin
  perform app.require_staff();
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
