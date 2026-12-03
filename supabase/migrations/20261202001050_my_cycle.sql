-- =============================================================================
-- 3.0.0: the employee's own cycle, once it is published – for "כרטיס אישי".
-- The score before it, the credit, the points of the cycle and the total; the duties with the
-- points of each (weight + the highest value added on any of its days, and what that value is);
-- against the group measured with him (only from 3 people up, so nobody's score can be told);
-- the duty count against his target, weekends, the last holiday duty in the year, and the gap.
-- Nothing of another employee by name. Nothing before the board is published.
-- =============================================================================

-- the value added to a duty – the highest of its days, as app.slot_points_units – and its name
create or replace function app.slot_added_value(p_slot uuid)
returns table (added numeric, name text, day date)
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (select * from slots where id = p_slot),
  t as (select tt.* from task_types tt join s on s.task_type_id = tt.id),
  span as (select (s.starts_at at time zone app.tz()) as a, (s.ends_at at time zone app.tz()) as b,
                  extract(epoch from s.ends_at - s.starts_at) / 60 as minutes from s),
  days as (select (span.a + i * interval '24 hours')::date as day
           from span cross join generate_series(0, greatest(ceil(span.minutes / (24 * 60))::int, 1) - 1) i)
  select m.value, m.name, d.day
  from days d cross join t cross join span
  join score_multipliers m on m.is_active
    and not (m.skip_shabbat_types and t.is_weekend_type)
    and not (t.includes_holidays and app.is_holiday_multiplier(m))
    and (cardinality(m.day_types) = 0
         or exists (select 1 from calendar_days c where c.day = d.day and c.day_type = any (m.day_types)))
    and (cardinality(m.holidays) = 0 and cardinality(m.holiday_kinds) = 0
         or exists (select 1 from calendar_days c where c.day = d.day and c.holiday is not null
                    and c.holiday = any (case when cardinality(m.holidays) = 0 then app.rest_holidays() else m.holidays end)
                    and (cardinality(m.holiday_kinds) = 0 or c.holiday_kind = any (m.holiday_kinds))))
    and (cardinality(m.weekdays) = 0 or extract(isodow from d.day)::int = any (m.weekdays))
    and (m.date_from is null or d.day >= m.date_from)
    and (m.date_to is null or d.day <= m.date_to)
    and (m.time_window is null
         or (extract(epoch from span.b - span.a) / 60 < 24 * 60
             and app.window_minutes(m.time_window, span.a, span.b) > extract(epoch from span.b - span.a) / 60 / 2))
  order by m.value desc, d.day
  limit 1
$$;

create or replace function public.my_cycle() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  sid uuid := app.my_soldier();
  today date := (now() at time zone app.tz())::date;
  c cycles;
  sn cycle_soldier_snapshot;
  grp_n int;
  out jsonb;
begin
  if sid is null then return null; end if;
  -- the cycle of "כרטיס אישי": the one we're in, else the next one – published only
  select * into c from cycles where end_date >= today order by start_date limit 1;
  if c.id is null or c.status not in ('published', 'closed') then return null; end if;
  select * into sn from cycle_soldier_snapshot where cycle_id = c.id and soldier_id = sid;
  if sn.soldier_id is null then return null; end if;

  select count(*) into grp_n from cycle_soldier_snapshot o
   where o.cycle_id = c.id and o.fairness_group is not distinct from sn.fairness_group
     and o.balance_population = sn.balance_population;

  out := jsonb_build_object(
    'cycle', jsonb_build_object('id', c.id, 'name', c.name),
    'before', round(sn.baseline_score, 1),
    'credit', coalesce((select round(cc.points, 1) from cycle_credits cc where cc.cycle_id = c.id and cc.soldier_id = sid), 0),
    'points', coalesce((select round(sum(a.normalized_points), 1) from assignments a join slots x on x.id = a.slot_id
                        where x.cycle_id = c.id and x.cancelled_at is null and a.soldier_id = sid
                          and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated')), 0),
    'target', (select cc.duty_target from cycle_credits cc where cc.cycle_id = c.id and cc.soldier_id = sid),
    'duties', coalesce((
      select jsonb_agg(jsonb_build_object(
               'slot_id', x.id, 'assignment_id', a.id, 'starts_at', x.starts_at, 'ends_at', x.ends_at, 'task', t.name,
               'reserve', a.status in ('reserve_idle', 'reserve_activated'),
               'activated', a.status = 'reserve_activated',
               'penalty', x.is_penalty_slot,
               'points', round(a.normalized_points, 1),
               'weight', t.weight,
               'added', av.added, 'added_name', av.name, 'added_day', av.day,
               'fixed', x.fixed_points is not null, 'surprise', x.is_surprise,
               'weekend', a.weekend_units > 0)
             order by x.starts_at)
      from assignments a
      join slots x on x.id = a.slot_id and x.cycle_id = c.id and x.cancelled_at is null
      join task_types t on t.id = x.task_type_id
      left join lateral app.slot_added_value(x.id) av on true
      where a.soldier_id = sid and a.status in ('assigned', 'done', 'reserve_idle', 'reserve_activated')), '[]'),
    'counted', (select count(*) from assignments a join slots x on x.id = a.slot_id
                where x.cycle_id = c.id and x.cancelled_at is null and not x.is_penalty_slot and a.soldier_id = sid
                  and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated')),
    'weekends', coalesce((select sum(a.weekend_units) from assignments a join slots x on x.id = a.slot_id
                          where x.cycle_id = c.id and x.cancelled_at is null and a.soldier_id = sid
                            and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated')), 0),
    'tolerance_pct', coalesce((app.setting('fairness_tolerance_pct') #>> '{}')::numeric, 20),
    'min_gap_days', coalesce((app.setting('min_gap_days') #>> '{}')::int, 0),
    'holiday_last', (select jsonb_build_object('day', h.day, 'name', cd.note, 'task', h.task_name)
                     from app.holiday_duties(least(today, c.start_date) - 366, c.end_date) h
                     left join calendar_days cd on cd.day = h.day
                     where h.soldier_id = sid order by h.day desc limit 1));

  -- the group's means, only from 3 up: with fewer, a mean would tell someone's score
  if grp_n >= 3 then
    with board as (
      select a.soldier_id, a.normalized_points, a.weekend_units
      from assignments a join slots x on x.id = a.slot_id
      where x.cycle_id = c.id and x.cancelled_at is null
        and ((a.role = 'performer' and a.status in ('assigned', 'done')) or a.status = 'reserve_activated')
    ),
    grp as (
      select o.baseline_score + coalesce(cc.points, 0)
               + coalesce((select sum(b.normalized_points) from board b where b.soldier_id = o.soldier_id), 0) as total,
             coalesce((select sum(b.weekend_units) from board b where b.soldier_id = o.soldier_id), 0) as weekends
      from cycle_soldier_snapshot o
      left join cycle_credits cc on cc.cycle_id = c.id and cc.soldier_id = o.soldier_id
      where o.cycle_id = c.id and o.fairness_group is not distinct from sn.fairness_group
        and o.balance_population = sn.balance_population
    )
    select out || jsonb_build_object('group', jsonb_build_object(
             'label', coalesce(sn.fairness_label, case sn.balance_population when 'career' then 'עובדי קבע' else 'עובדי חובה' end),
             'size', grp_n,
             'avg', round(avg(g.total), 1),
             'weekends_avg', round(avg(g.weekends), 1)))
      into out from grp g;
  end if;
  return out;
end $$;
revoke all on function public.my_cycle() from public, anon;
grant execute on function public.my_cycle() to authenticated;
