-- =============================================================================
-- 2.94.0: the best of several attempts, never worse than the draft. A full run makes up to
-- solver_attempts attempts (3) within solver_total_seconds (600 = 10 minutes) and keeps the best by
-- the draft checks' measures; any run hands back the draft as it is when the draft is better.
-- =============================================================================

insert into settings (key, value) values ('solver_attempts', '3'), ('solver_total_seconds', '600')
on conflict (key) do nothing;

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
      'total_seconds', coalesce((app.setting('solver_total_seconds') #>> '{}')::numeric, 600)),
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
