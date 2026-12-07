-- 3.5.8 – the employee's swap list: a request turned down or cancelled shows three days, then goes;
-- one that went through stays until its duties are done; an open one until the duty passed.

CREATE OR REPLACE FUNCTION public.my_swaps()
 RETURNS TABLE(id uuid, kind text, status text, mine boolean, other_name text, give_task text, give_starts_at timestamp with time zone, give_ends_at timestamp with time zone, take_task text, take_starts_at timestamp with time zone, take_ends_at timestamp with time zone, reason text, created_at timestamp with time zone, expired boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select r.id, r.kind, r.status, r.requested_by = app.my_soldier(),
         case when r.requested_by = app.my_soldier() then tg.full_name else rq.full_name end,
         ta.name, sa.starts_at, sa.ends_at, tb.name, sb.starts_at, sb.ends_at,
         r.decision_reason, r.created_at,
         r.status = 'pending_peer' and least(sa.starts_at, coalesce(sb.starts_at, sa.starts_at))
           < now() + make_interval(hours => coalesce((app.setting('swap_cutoff_hours') #>> '{}')::int, 24))
  from swap_requests r
  join soldiers rq on rq.id = r.requested_by
  join soldiers tg on tg.id = r.target_soldier_id
  join assignments a on a.id = r.assignment_id join slots sa on sa.id = a.slot_id join task_types ta on ta.id = sa.task_type_id
  left join assignments b on b.id = r.counter_assignment_id left join slots sb on sb.id = b.slot_id
  left join task_types tb on tb.id = sb.task_type_id
  where app.my_soldier() is not null and app.my_soldier() in (r.requested_by, r.target_soldier_id)
    and r.created_at > now() - interval '60 days'
    -- 3.5.8: what is over gives way – turned down or cancelled: three days after; went through: until
    -- its duties are done; still open: until the duty passed
    and case
      when r.status in ('rejected', 'cancelled') then coalesce(r.decided_at, r.created_at) > now() - interval '3 days'
      else greatest(sa.ends_at, coalesce(sb.ends_at, sa.ends_at)) > now()
    end
  order by r.created_at desc
$function$;
