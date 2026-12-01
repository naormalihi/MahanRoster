-- =============================================================================
-- 2.92.0: a minimum gap between two duties of one employee – a week by default. From the end of a
-- duty to the start of his next one (a reserve counts like a duty: if he is called the gap must
-- hold). The engine keeps it as a hard rule; in the manual-edit candidates a closer duty is a rest
-- conflict. A system setting (settings.min_gap_days); 0 = only the duty's own rest.
-- =============================================================================

insert into settings (key, value) values ('min_gap_days', '7') on conflict (key) do nothing;

create or replace function public.build_solver_input(p_cycle uuid, p_kind job_kind default 'full') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  base jsonb;
begin
  base := app.build_solver_input_base(p_cycle, p_kind);
  return base || jsonb_build_object(
    -- the least time between two duties of one employee (2.92), on top of the unit's settings
    'settings', (base -> 'settings') || jsonb_build_object('min_gap_days', coalesce((app.setting('min_gap_days') #>> '{}')::int, 0)),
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

CREATE OR REPLACE FUNCTION app.slot_candidates_for(p_slot uuid, p_only uuid DEFAULT NULL::uuid)
 RETURNS TABLE(soldier_id uuid, reasons text[], conflicts jsonb, cycle_points numeric, cycle_duties integer, in_slot text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
declare
  s        slots;
  t        task_types;
  c        cycles;
  first_d  date;
  last_d   date;
  from_ts  timestamptz;
  last_slot_day date;
  night_hit boolean;
begin
  select * into s from slots where id = p_slot;
  if not found then raise exception 'slot % not found', p_slot; end if;
  select * into t from task_types where id = s.task_type_id;
  select * into c from cycles where id = s.cycle_id;
  first_d := (s.starts_at at time zone app.tz())::date;
  last_d  := ((s.ends_at - interval '1 microsecond') at time zone app.tz())::date;
  from_ts := least(coalesce(s.briefing_at, s.starts_at), s.starts_at);
  select greatest(c.end_date, max((x.ends_at at time zone app.tz())::date)) into last_slot_day
  from slots x where x.cycle_id = c.id and x.cancelled_at is null;
  night_hit := app.slot_window_minutes(app.setting('night_window') #>> '{}', s) > 0;

  return query
  with sn as (
    select sn.*, so.second_role_signed_at, so.gender, so.enlistment_date, so.release_date, so.career_start_date, so.unit_join_date, so.range_valid_until,
           so.tash_level, app.home_nightly_on(so, c.start_date) as home_nightly
    from cycle_soldier_snapshot sn join soldiers so on so.id = sn.soldier_id
    where sn.cycle_id = c.id and (p_only is null or sn.soldier_id = p_only)
  ),
  rk as (
    select coalesce(rmin.sort_order, tmin.sort_order) as lo, coalesce(rmax.sort_order, tmax.sort_order) as hi
    from (select 1) d
    left join ranks rmin on rmin.id = s.rank_min_id left join ranks rmax on rmax.id = s.rank_max_id
    left join ranks tmin on tmin.id = t.rank_min_id left join ranks tmax on tmax.id = t.rank_max_id
  ),
  mine as (   -- the soldier's other live duties in any cycle, with rest
    select a.soldier_id, a.slot_id, a.role, x.starts_at, x.ends_at, tt.name as task_name, tt.min_rest_hours
    from assignments a join slots x on x.id = a.slot_id join task_types tt on tt.id = x.task_type_id
    where a.status not in ('dropped', 'cancelled_approved', 'swapped_out') and x.cancelled_at is null
  )
  select sn.soldier_id,
    array_remove(array[
      case when t.service_restriction <> 'any' and sn.service_type::text <> t.service_restriction then 'service' end,
      case when not t.qualifying_duty and sn.qualifies_day_only then 'qualifying_only' end,
      case when not t.qualifying_duty and cardinality(t.eligible_populations) > 0
             and not (t.eligible_populations && sn.populations) then 'population' end,
      case when s.allowed_rank_ids is not null
             then case when not exists (select 1 from ranks r where r.id = any(s.allowed_rank_ids) and r.sort_order = coalesce(sn.rank_order, 0)) then 'rank' end
           when t.allowed_rank_ids is not null
             then case when not exists (select 1 from ranks r where r.id = any(t.allowed_rank_ids) and r.sort_order = coalesce(sn.rank_order, 0)) then 'rank' end
           when ((select lo from rk) is not null and coalesce(sn.rank_order, 0) < (select lo from rk))
             or ((select hi from rk) is not null and coalesce(sn.rank_order, 0) > (select hi from rk)) then 'rank' end,
      case when coalesce(s.gender, t.gender) is not null and sn.gender is distinct from coalesce(s.gender, t.gender) then 'gender' end,
      case when sn.is_shachar and sn.service_type = 'mandatory' and not t.shachar_compatible then 'shachar' end,
      case when t.shachar_only and not (sn.is_shachar and sn.service_type = 'mandatory') then 'shachar_only' end,
      case when sn.second_role_signed_at <= last_d and not t.second_role_allowed then 'second_role' end,
      case when sn.home_nightly and night_hit and t.tash_rule <> 'home' then 'home_nightly' end,
      case when t.tash_rule = 'closed' and (sn.home_nightly or sn.tash_level is not null) then 'tash_closed' end,
      -- הת"ש 3–6: nights on base in any week (this duty + his other duties) at most 7 − level
      case when not sn.home_nightly and sn.tash_level between 1 and 6 and exists (
             select 1 from (
               select app.week_of(n) as wk, count(*) as nights from (
                 select unnest(app.slot_nights(s)) as n
                 union all
                 select unnest(app.slot_nights(x)) from assignments a join slots x on x.id = a.slot_id
                 where a.soldier_id = sn.soldier_id and app.performs(a.role, a.status) and x.id <> s.id and x.cancelled_at is null
                   and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')
                   and x.starts_at < s.ends_at + interval '8 days' and x.ends_at > s.starts_at - interval '8 days'
               ) all_n group by 1
             ) w
             where w.wk in (select app.week_of(n) from unnest(app.slot_nights(s)) n)
               and w.nights > 7 - sn.tash_level) then 'tash_nights' end,
      -- 2.89: an expired range no longer keeps him off armed duties – he is told to complete one
      case when sn.enlistment_date is not null and first_d < sn.enlistment_date then 'not_enlisted' end,
      case when sn.release_date is not null and last_d > sn.release_date then 'released' end,
      (select case cs.service when 'career' then 'before_career' else 'after_career' end
       from app.career_switch(sn.career_start_date, c.start_date, c.end_date) cs
       where first_d <= cs.off_to and last_d >= cs.off_from),
      case when sn.unit_join_date is not null
             and first_d < sn.unit_join_date + coalesce((app.setting('grace_days') #>> '{}')::int, 0) then 'grace' end,
      case when exists (
             select 1 from exemptions e join exemption_types et on et.id = e.exemption_type_id
             cross join lateral (select app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids) as scope) sc
             where e.soldier_id = sn.soldier_id and e.status = 'approved' and not et.qualifies_day_only
               and e.start_date <= last_d and e.end_date >= first_d
               and (sc.scope is null or t.id = any(sc.scope))
               and (e.restricted_hours is null or app.slot_window_minutes(e.restricted_hours, s) > 0)) then 'exemption' end,
      case when exists (select 1 from absences a where a.soldier_id = sn.soldier_id and a.status = 'active'
                        and a.starts_at < s.ends_at and a.ends_at > from_ts) then 'absence' end,
      case when exists (select 1 from date_blocks b where b.soldier_id = sn.soldier_id and b.status = 'active'
                        and b.day between (from_ts at time zone app.tz())::date and last_d) then 'date_block' end,
      case when exists (select 1 from personal_constraints pc where pc.soldier_id = sn.soldier_id
                        and (pc.valid_until is null or pc.valid_until >= first_d)
                        and (pc.task_type_id is null or pc.task_type_id = t.id)
                        and (pc.time_window is null or app.slot_window_minutes(pc.time_window, s) > 0)) then 'personal_constraint' end
    ], null),
    coalesce((
      select jsonb_agg(jsonb_build_object('slot_id', m.slot_id, 'task', m.task_name, 'role', m.role,
                                          'starts_at', m.starts_at, 'ends_at', m.ends_at) order by m.starts_at)
      from mine m
      where m.soldier_id = sn.soldier_id and m.slot_id <> s.id
        and m.starts_at < s.ends_at + greatest(make_interval(hours => t.min_rest_hours), make_interval(days => coalesce((app.setting('min_gap_days') #>> '{}')::int, 0)), interval '1 minute')
        and m.ends_at + greatest(make_interval(hours => m.min_rest_hours), make_interval(days => coalesce((app.setting('min_gap_days') #>> '{}')::int, 0)), interval '1 minute') > s.starts_at), '[]'::jsonb),
    sn.baseline_score + coalesce((
      select sum(a.normalized_points) from assignments a join slots x on x.id = a.slot_id
      where a.soldier_id = sn.soldier_id and x.cycle_id = c.id and app.performs(a.role, a.status)
        and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')), 0),
    (select count(*)::int from assignments a join slots x on x.id = a.slot_id
     where a.soldier_id = sn.soldier_id and x.cycle_id = c.id
       and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')),
    (select a.role::text from assignments a where a.slot_id = s.id and a.soldier_id = sn.soldier_id
       and a.status not in ('dropped', 'cancelled_approved', 'swapped_out') limit 1)
  from sn;
end $function$;
