-- =============================================================================
-- 3.2.0: the load cap – a soldier's duties in a cycle at most his group's mean + 3 (at least 2), so
-- one far below in score makes it up over several cycles, not all at once. Soft in the engine.
-- =============================================================================
insert into settings (key, value) values ('load_cap_over', '3'::jsonb), ('load_cap_min', '2'::jsonb)
on conflict (key) do nothing;

create or replace function public.build_solver_input(p_cycle uuid, p_kind job_kind default 'full') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  base jsonb;
  cy cycles;
begin
  select * into cy from cycles where id = p_cycle;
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
      'fairness_tolerance_pct', coalesce((app.setting('fairness_tolerance_pct') #>> '{}')::numeric, 20),
      -- the load cap (3.2): a soldier's duties in a cycle – at most his group's mean + over, at least min
      'load_cap_over', coalesce((app.setting('load_cap_over') #>> '{}')::int, 3),
      'load_cap_min', coalesce((app.setting('load_cap_min') #>> '{}')::int, 2)),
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
      select jsonb_agg(cd.day order by cd.day) from calendar_days cd
      where cd.day between cy.start_date - 1 and cy.end_date + 1 and app.is_holiday_eve(cd.day)), '[]'),
    -- annual tasks (3.1): this cycle's slots of them, and each one's last before the cycle
    'annual_slots', coalesce((
      select jsonb_agg(x.id::text) from slots x join task_types t on t.id = x.task_type_id and t.is_annual
      where x.cycle_id = p_cycle and x.cancelled_at is null and not x.is_penalty_slot), '[]'),
    'annual_last', coalesce((
      select jsonb_object_agg(d.soldier_id::text, d.last)
      from (select h.soldier_id, max(h.day) as last from app.annual_duties(cy.start_date - 366, cy.start_date - 1) h
            where h.cycle_id is distinct from p_cycle group by h.soldier_id) d), '{}'));
end $$;
