-- 2.81.0: holiday fairness counts only ערב חג. A duty on a holiday eve goes first to whoever did not
-- do one in the year before the cycle – by the system's history, or by a date אחראי השיבוצים entered
-- for an eve done before the system (the first cycle).

alter table soldiers add column if not exists last_holiday_eve date;
comment on column soldiers.last_holiday_eve is
  'ערב חג אחרון שביצע לפני המערכת – הוזן ידנית; נחשב שנה מהתאריך, כמו ערב חג שבוצע במערכת';

-- a holiday eve: by its type, or by its name (the eve of a rest-day holiday, even if retyped)
create or replace function app.is_holiday_eve(p_day date) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from calendar_days cd where cd.day = p_day
                   and (cd.day_type in ('holiday_eve', 'major_holiday_eve')
                        or (cd.holiday_kind = 'eve' and cd.holiday = any (app.rest_holidays()))))
$$;

-- the eve duties each soldier did: published duties on a holiday eve, and the dates entered by hand
create or replace function app.holiday_duties(p_from date, p_to date)
returns table (soldier_id uuid, day date, task_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.soldier_id, d::date, t.name
  from assignments a
  join slots x on x.id = a.slot_id
  join cycles c on c.id = x.cycle_id and c.status in ('published', 'closed')
  join task_types t on t.id = x.task_type_id
  cross join lateral generate_series((x.starts_at at time zone app.tz())::date,
                                     ((x.ends_at - interval '1 microsecond') at time zone app.tz())::date,
                                     interval '1 day') d
  where x.cancelled_at is null and not x.is_penalty_slot
    and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated')
    and d::date between p_from and p_to
    and app.is_holiday_eve(d::date)
  union all
  select s.id, s.last_holiday_eve, 'סומן ידנית'
  from soldiers s
  where s.last_holiday_eve between p_from and p_to
$$;

create or replace function public.build_solver_input(p_cycle uuid, p_kind job_kind default 'full') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return app.build_solver_input_base(p_cycle, p_kind) || jsonb_build_object(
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
