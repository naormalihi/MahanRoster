-- =============================================================================
-- 2.97.0: draft checks – a holiday eve again. Duties of the cycle on a holiday eve (a reserve counts
-- as if activated) of an employee who did another eve in the year before it: in the published
-- history, by a date entered by hand, or earlier in this same draft.
-- =============================================================================

create or replace function public.draft_holiday_repeats(p_cycle uuid)
returns table (soldier_id uuid, slot_id uuid, role text, day date, day_name text, task_name text,
               prev_day date, prev_name text, prev_task text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  c cycles;
begin
  perform app.require_staff();
  select * into c from cycles where id = p_cycle;
  if not found then raise exception 'cycle % not found', p_cycle; end if;
  return query
  with mine as (   -- this cycle's duties on a holiday eve
    select a.soldier_id, x.id as slot_id, a.role::text as role, d::date as day, t.name as task_name
    from assignments a
    join slots x on x.id = a.slot_id and x.cycle_id = p_cycle and x.cancelled_at is null and not x.is_penalty_slot
    join task_types t on t.id = x.task_type_id
    cross join lateral generate_series((x.starts_at at time zone app.tz())::date,
                                       ((x.ends_at - interval '1 microsecond') at time zone app.tz())::date,
                                       interval '1 day') d
    where a.status not in ('dropped', 'cancelled_approved', 'swapped_out')
      and a.role in ('performer', 'reserve')
      and app.is_holiday_eve(d::date)
  ),
  before as (      -- eves done before: history outside this cycle, and this cycle's own
    select h.soldier_id, null::uuid as slot_id, h.day, h.task_name
    from app.holiday_duties(c.start_date - 366, c.end_date) h
    where h.day < c.start_date or h.day > c.end_date or h.task_name = 'סומן ידנית'
    union all
    select m.soldier_id, m.slot_id, m.day, m.task_name from mine m
  )
  select m.soldier_id, m.slot_id, m.role, m.day, cd.note, m.task_name, p.day, pd.note, p.task_name
  from mine m
  left join calendar_days cd on cd.day = m.day
  cross join lateral (
    select b.day, b.task_name from before b
    where b.soldier_id = m.soldier_id and b.day < m.day and b.day >= m.day - 365
      and b.slot_id is distinct from m.slot_id
    order by b.day desc limit 1) p
  left join calendar_days pd on pd.day = p.day
  order by m.day, m.soldier_id;
end $$;

revoke execute on function public.draft_holiday_repeats(uuid) from public, anon;
grant execute on function public.draft_holiday_repeats(uuid) to authenticated;
