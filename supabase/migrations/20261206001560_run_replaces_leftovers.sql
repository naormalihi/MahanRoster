-- 3.4.13: a run on a cycle that is not on the board replaces every row but the manual ones. A board
-- that was published and then taken back left rows the engine does not know – an approved swap's
-- duty, an activated reserve – and the next run kept them: the same person held a duty the engine
-- had given to another (its scores and the check's then differed by that duty).

CREATE OR REPLACE FUNCTION public.apply_solver_result(p_job uuid, p_result jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j        schedule_jobs;
  n        int;
  pub      boolean;  -- 3.4.13: a cycle not on the board – the run replaces all but the manual rows
begin
  perform app.require_staff();
  select * into j from schedule_jobs where id = p_job for update;
  if not found then raise exception 'job % not found', p_job; end if;
  if j.status = 'done' then raise exception 'job % was already applied', p_job; end if;
  select c.status = 'published' into pub from cycles c where c.id = j.cycle_id;

  if (p_result ->> 'status') not in ('OPTIMAL', 'FEASIBLE') then
    update schedule_jobs set status = 'failed', result = p_result, finished_at = now(),
           error = 'engine status ' || (p_result ->> 'status') where id = p_job;
    return 0;
  end if;

  -- A new run replaces the previous draft of the engine; manual and published rows stay.
  -- A row that stays may be paired with an engine performer that goes (a manual reserve next to
  -- the engine's performer): unpair it first – it is paired again below.
  update assignments res set paired_assignment_id = null
  from assignments gone join slots sl on sl.id = gone.slot_id
  where res.paired_assignment_id = gone.id
    and sl.cycle_id = j.cycle_id and gone.source <> 'manual' and (gone.status = 'draft' and gone.source = 'solver' or not pub);
  -- 3.4.9: what still points at a draft row that goes – a swap request on it (made while the cycle
  -- was out, or from a draft it went back to), a penalty's dropped duty – would stop the run: a swap
  -- request on a draft that is replaced is dropped (it asked about a duty that no longer exists), and a
  -- penalty forgets the draft row.
  delete from swap_requests q
  using assignments gone join slots sl on sl.id = gone.slot_id
  where (q.assignment_id = gone.id or q.counter_assignment_id = gone.id)
    and sl.cycle_id = j.cycle_id and gone.source <> 'manual' and (gone.status = 'draft' and gone.source = 'solver' or not pub);
  update penalties pe set dropped_assignment_id = null
  from assignments gone join slots sl on sl.id = gone.slot_id
  where pe.dropped_assignment_id = gone.id
    and sl.cycle_id = j.cycle_id and gone.source <> 'manual' and (gone.status = 'draft' and gone.source = 'solver' or not pub);
  update assignments x set replaced_assignment_id = null
  from assignments gone join slots sl on sl.id = gone.slot_id
  where x.replaced_assignment_id = gone.id
    and sl.cycle_id = j.cycle_id and gone.source <> 'manual' and (gone.status = 'draft' and gone.source = 'solver' or not pub);
  delete from assignments a using slots sl
  where sl.id = a.slot_id and sl.cycle_id = j.cycle_id and a.source <> 'manual' and (a.status = 'draft' and a.source = 'solver' or not pub);

  insert into assignments (slot_id, soldier_id, gaf_id, role, status, is_penalty, points,
                           factor_at_time, normalized_points, weekend_units, explanation, source,
                           received_via, received_at)
  select sl.id, s.id, s.gaf_id, (r ->> 'role')::assignment_role, 'draft', sl.is_penalty_slot,
         (r ->> 'points')::numeric,
         case when (r ->> 'normalized_points')::numeric > 0
              then round((r ->> 'points')::numeric / (r ->> 'normalized_points')::numeric, 2) else 1 end,
         (r ->> 'normalized_points')::numeric,
         case when r ->> 'role' = 'performer' and not sl.is_penalty_slot
              then app.weekend_units(sl.starts_at, sl.ends_at) else 0 end,
         r ->> 'explanation', 'solver', 'system', now()
  from jsonb_array_elements(p_result -> 'assignments') r
  join slots sl on sl.id = (r ->> 'slot_id')::uuid and sl.cycle_id = j.cycle_id
  join soldiers s on s.id = (r ->> 'soldier_id')::uuid
  where not exists (   -- fixed rows are already in the table
    select 1 from assignments a
    where a.slot_id = sl.id and a.soldier_id = s.id
      and a.status not in ('dropped', 'cancelled_approved', 'swapped_out'));
  get diagnostics n = row_count;

  -- Pair each reserve with a performer of the same slot, same gaf first.
  update assignments res set paired_assignment_id = (
    select p.id from assignments p
    where p.slot_id = res.slot_id and p.role = 'performer'
      and p.status not in ('dropped', 'cancelled_approved', 'swapped_out')
    order by (p.gaf_id = res.gaf_id) desc, p.created_at
    limit 1)
  from slots sl
  where sl.id = res.slot_id and sl.cycle_id = j.cycle_id and res.role = 'reserve' and res.paired_assignment_id is null;

  update schedule_jobs set status = 'done', result = p_result, progress = 100, finished_at = now() where id = p_job;
  update cycles set status = 'review' where id = j.cycle_id and status = 'scheduling';
  return n;
end $function$;
