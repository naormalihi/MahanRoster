-- =============================================================================
-- 3.1.0: annual tasks (אמ״ת/הגנ״ש) – a task type marked "once a year". Whoever did one longest ago
-- (or never) first; not twice within a year, unless no one else fits (then the board marks it).
-- The tasks marked so share one turn: one of them a year. Their last one is counted from the
-- assignments – in a draft too – and, for before the system, from a date on the employee's card.
-- =============================================================================

alter table task_types add column if not exists is_annual boolean not null default false;
comment on column task_types.is_annual is
  'משימה שנתית (3.1): פעם בשנה לכל עובד – קודם מי שעשה לפני הכי הרבה זמן; לא פעמיים בתוך שנה אלא אם אין מתאים אחר';
alter table soldiers add column if not exists last_annual_task date;
comment on column soldiers.last_annual_task is 'ביצוע אחרון של משימה שנתית לפני המערכת (3.1)';

-- each annual task done, by day: the assignments (a performer's, in any cycle, the draft's too)
-- and the date entered on the card
create or replace function app.annual_duties(p_from date, p_to date)
returns table (soldier_id uuid, day date, task_name text, slot_id uuid, cycle_id uuid, draft boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.soldier_id, (x.starts_at at time zone app.tz())::date, t.name, x.id, x.cycle_id, a.status = 'draft'
  from assignments a
  join slots x on x.id = a.slot_id and x.cancelled_at is null and not x.is_penalty_slot
  join task_types t on t.id = x.task_type_id and t.is_annual
  where a.role = 'performer' and a.status in ('draft', 'assigned', 'done')
    and (x.starts_at at time zone app.tz())::date between p_from and p_to
  union all
  select s.id, s.last_annual_task, 'סומן ידנית', null, null, false
  from soldiers s where s.last_annual_task between p_from and p_to
$$;
revoke all on function app.annual_duties(date, date) from public, anon;

-- the engine's input: the annual slots, and each one's last annual task before the cycle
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

-- the board's check (3.1): an annual task to one who did one within the year before it – this
-- cycle's own too; and whether anyone else fitted (else it was the only way to staff it)
create or replace function public.draft_annual_repeats(p_cycle uuid)
returns table (soldier_id uuid, slot_id uuid, day date, task_name text, prev_day date, prev_task text, no_other boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  c cycles;
begin
  perform app.require_staff();
  select * into c from cycles where id = p_cycle;
  if not found then raise exception 'cycle % not found', p_cycle; end if;
  return query
  with done as (select * from app.annual_duties(c.start_date - 366, c.end_date)),
  mine as (select * from done d where d.cycle_id = p_cycle),
  rep as (
    select m.soldier_id, m.slot_id, m.day, m.task_name, p.day as prev_day, p.task_name as prev_task
    from mine m
    cross join lateral (
      select b.day, b.task_name from done b
      where b.soldier_id = m.soldier_id and b.day <= m.day and b.day > m.day - 365
        and b.slot_id is distinct from m.slot_id
        and (b.day < m.day or b.slot_id::text < m.slot_id::text)
      order by b.day desc limit 1) p
  )
  select r.soldier_id, r.slot_id, r.day, r.task_name, r.prev_day, r.prev_task,
         not exists (
           select 1 from app.slot_candidates_for(r.slot_id) cf
           where cf.soldier_id <> r.soldier_id and cardinality(cf.reasons) = 0
             and not exists (select 1 from done b where b.soldier_id = cf.soldier_id
                               and b.day > r.day - 365 and b.day < r.day + 365 and b.slot_id is distinct from r.slot_id))
  from rep r
  order by r.day, r.soldier_id;
end $$;
revoke execute on function public.draft_annual_repeats(uuid) from public, anon;
grant execute on function public.draft_annual_repeats(uuid) to authenticated;

-- personnel (3.1): each one's annual tasks in the year back from today and on – the last, whether
-- it is still a draft's, and how many
create or replace function public.annual_summary()
returns table (soldier_id uuid, last_day date, last_task text, draft boolean, in_year int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  today date := (now() at time zone app.tz())::date;
begin
  perform app.require_staff();
  return query
  select distinct on (d.soldier_id) d.soldier_id, d.day, d.task_name, d.draft,
         (count(*) over (partition by d.soldier_id))::int
  from app.annual_duties(today - 365, today + 366) d
  order by d.soldier_id, d.day desc;
end $$;
revoke execute on function public.annual_summary() from public, anon;
grant execute on function public.annual_summary() to authenticated;
