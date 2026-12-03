-- =============================================================================
-- 3.1.2: a holiday eve in another cycle's draft counts too, as an annual task does (3.1) – so the
-- next cycle's run, and personnel, see it before that board is published. A cycle's own eves are
-- outside the ranges its callers ask for (they look before it, or drop its days), so nothing counts
-- twice.
-- =============================================================================
create or replace function app.holiday_duties(p_from date, p_to date)
returns table (soldier_id uuid, day date, task_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.soldier_id, d::date, t.name
  from assignments a
  join slots x on x.id = a.slot_id
  join cycles c on c.id = x.cycle_id
  join task_types t on t.id = x.task_type_id
  cross join lateral generate_series((x.starts_at at time zone app.tz())::date,
                                     ((x.ends_at - interval '1 microsecond') at time zone app.tz())::date,
                                     interval '1 day') d
  where x.cancelled_at is null and not x.is_penalty_slot
    and (
      -- a published board: what was done, a reserve when he was called
      (c.status in ('published', 'closed')
       and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated'))
      -- a draft: who is to do it (3.1.2)
      or (c.status not in ('published', 'closed') and a.role = 'performer' and a.status = 'draft'))
    and d::date between p_from and p_to
    and app.is_holiday_eve(d::date)
  union all
  select s.id, s.last_holiday_eve, 'סומן ידנית'
  from soldiers s
  where s.last_holiday_eve between p_from and p_to
$$;
