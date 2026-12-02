-- =============================================================================
-- 2.96.1: a run scores its attempts with the board's balance tolerance; and when it kept the draft
-- (the draft scored better), the coordinator can still take the run's own best schedule.
-- =============================================================================

create or replace function public.build_solver_input(p_cycle uuid, p_kind job_kind default 'full') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  base jsonb;
begin
  base := app.build_solver_input_base(p_cycle, p_kind);
  return base || jsonb_build_object(
    -- the least time between two duties of one employee (2.92), on top of the unit's settings
    'settings', (base -> 'settings') || jsonb_build_object(
      'min_gap_days', coalesce((app.setting('min_gap_days') #>> '{}')::int, 0),
      -- a full run makes several attempts and keeps the best (2.94); an update or a published
      -- cycle's run – one
      'attempts', case when p_kind = 'full' then greatest(1, coalesce((app.setting('solver_attempts') #>> '{}')::int, 3)) else 1 end,
      'total_seconds', coalesce((app.setting('solver_total_seconds') #>> '{}')::numeric, 600),
      -- the board's balance tolerance, so the run scores its attempts as the board does (2.96.1)
      'fairness_tolerance_pct', coalesce((app.setting('fairness_tolerance_pct') #>> '{}')::numeric, 20)),
    -- the draft the run would replace: the result is never worse than it (2.94); a published
    -- cycle has none – its facts are fixed
    'baseline', coalesce((
      select jsonb_agg(jsonb_build_object('slot_id', a.slot_id::text, 'soldier_id', a.soldier_id::text, 'role', a.role::text))
      from assignments a join slots sl on sl.id = a.slot_id join cycles c on c.id = sl.cycle_id
      where p_kind in ('full', 'update') and sl.cycle_id = p_cycle and sl.cancelled_at is null and c.status not in ('published', 'closed')
        and a.status = 'draft' and a.source = 'solver' and a.role in ('performer', 'reserve')), '[]'::jsonb),
    'excluded', coalesce((
      select jsonb_agg(distinct jsonb_build_object('slot_id', d.slot_id::text, 'soldier_id', d.soldier_id::text))
      from assignments d join slots sl on sl.id = d.slot_id
      where sl.cycle_id = p_cycle and sl.cancelled_at is null
        and d.status = 'dropped'
        and not exists (select 1 from assignments x where x.slot_id = d.slot_id and x.soldier_id = d.soldier_id
                          and x.status not in ('dropped', 'cancelled_approved', 'swapped_out'))), '[]'),
    -- holiday eves – the "one a year" fairness looks only at them (2.81)
    'holiday_eves', coalesce((
      select jsonb_agg(cd.day order by cd.day) from calendar_days cd join cycles c on c.id = p_cycle
      where cd.day between c.start_date - 1 and c.end_date + 1 and app.is_holiday_eve(cd.day)), '[]'));
end $$;

-- The run kept the draft – take its own best schedule anyway. Only the cycle's latest run, while
-- the cycle is not published and nothing else runs; recorded as a run of its own.
create or replace function public.apply_job_alternative(p_job uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j      schedule_jobs;
  new_id uuid;
begin
  perform app.require_staff();
  select * into j from schedule_jobs where id = p_job;
  if not found then raise exception 'job % not found', p_job; end if;
  if j.status <> 'done' or j.result -> 'alternative' is null or jsonb_typeof(j.result -> 'alternative') <> 'object' then
    raise exception 'לריצה הזו אין שיבוץ חלופי';
  end if;
  if exists (select 1 from schedule_jobs where cycle_id = j.cycle_id and id <> j.id
             and (created_at > j.created_at or params ->> 'alternative_of' = p_job::text)) then
    raise exception 'יש הרצה חדשה יותר – השיבוץ החלופי כבר לא רלוונטי';
  end if;
  if exists (select 1 from schedule_jobs where cycle_id = j.cycle_id and status in ('queued', 'running')) then
    raise exception 'מנוע השיבוץ רץ כרגע';
  end if;
  if exists (select 1 from cycles where id = j.cycle_id and status in ('published', 'closed')) then
    raise exception 'המחזור כבר פורסם';
  end if;
  insert into schedule_jobs (cycle_id, kind, status, input, params, requested_by, started_at)
  values (j.cycle_id, j.kind, 'running', j.input, jsonb_build_object('alternative_of', p_job), auth.uid(), now())
  returning id into new_id;
  perform public.apply_solver_result(new_id,
    (j.result -> 'alternative') || jsonb_build_object('warnings',
      jsonb_build_array('הוחלף לפי בחירה: השיבוץ של ההרצה במקום הטיוטה שנשמרה') || coalesce(j.result -> 'alternative' -> 'warnings', '[]'::jsonb)));
  return new_id;
end $$;
revoke execute on function public.apply_job_alternative(uuid) from public, anon;
grant execute on function public.apply_job_alternative(uuid) to authenticated;
