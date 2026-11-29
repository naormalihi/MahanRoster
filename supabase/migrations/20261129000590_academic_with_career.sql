-- =============================================================================
-- אקדמאי (2.80.0): an academic officer in חובה is placed and measured with the קבע – career-only
-- duties are open to him, the mandatory-only ones are not, his fairness group and average are the
-- קבע's. His service on file stays חובה (reports, filters). Nothing to enter: the academic ranks
-- (אקדמאי 1–2, קמ"א / קא"ב) carry it. Moving into the קבע population starts him from its average,
-- as a חובה → קבע switch (in the first cycle too: the opening score given as חובה is replaced).
-- =============================================================================

alter table ranks add column if not exists balance_with_career boolean not null default false;
update ranks set balance_with_career = true
 where name like 'אקדמאי %' or aliases && array['קמ"א', 'קא"ב'];

create or replace function app.duty_service(p_service service_type, p_with_career boolean) returns service_type
language sql immutable as $$
  select case when p_service = 'mandatory' and coalesce(p_with_career, false) then 'career'::service_type else p_service end
$$;

CREATE OR REPLACE FUNCTION public.snapshot_cycle(p_cycle uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c        cycles;
  win_from date;
  n        int;
begin
  perform app.require_staff();
  select * into c from cycles where id = p_cycle;
  if not found then raise exception 'cycle % not found', p_cycle; end if;
  win_from := c.start_date - make_interval(months => (app.setting('score_window_months') #>> '{}')::int);

  delete from cycle_soldier_snapshot where cycle_id = p_cycle;
  -- a switch found at this cycle is found again below (or not, if the dates changed)
  update soldiers set service_switch_at = null, service_switch_score = null, service_switch_to = null,
                      service_switch_drops_correction = false
   where service_switch_at = c.start_date;

  insert into cycle_soldier_snapshot (
    cycle_id, soldier_id, service_type, rank_id, rank_order, populations, balance_population,
    is_parent, qualifies_day_only, is_shachar, baseline_score, baseline_weekends, baseline_reserves)
  select
    p_cycle,
    s.id,
    svc.v,
    r.id,
    r.sort_order,
    array(select distinct x from unnest(array[svc.v::text] || coalesce(r.population_tags, '{}')) x order by x),
    svc.v::text,
    parent.v,
    parent.v or exists (
      select 1 from exemptions e join exemption_types et on et.id = e.exemption_type_id
      where e.soldier_id = s.id and e.status = 'approved' and et.qualifies_day_only
        and e.start_date <= c.end_date and e.end_date >= c.start_date),
    s.is_shachar,
    coalesce(hist.points, 0)
      -- corrections: from the window – or, after a service switch, those given for the switch cycle on
      + coalesce((select sum(points) from score_adjustments sa
                  where sa.soldier_id = s.id
                    and sa.effective_date >= coalesce(case when s.service_switch_drops_correction then sw.at else sw.at - 1 end, win_from)
                    and sa.effective_date < c.start_date), 0)
      + case when s.opening_score_at >= sw.from_day then coalesce(s.opening_score, 0) else 0 end
      -- availability credits of earlier published cycles inside the window
      + coalesce((select sum(cc.points) from cycle_credits cc join cycles pc on pc.id = cc.cycle_id
                  where cc.soldier_id = s.id and pc.status in ('published', 'closed')
                    and pc.start_date >= sw.from_day and pc.start_date < c.start_date), 0)
      -- חובה ↔ קבע: the earlier service's points don't count – the average of the new group does
      + case when sw.at is not null and sw.at >= win_from then coalesce(s.service_switch_score, 0) else 0 end,
    coalesce(hist.weekends, 0),
    coalesce(hist.reserves, 0)
  from soldiers s
  left join lateral (
    select case when s.appointment_rank_id is not null
                 and (s.appointment_rank_until is null or s.appointment_rank_until >= c.start_date)
                then s.appointment_rank_id else s.computed_rank_id end as rank_id
  ) rk on true
  left join ranks r on r.id = rk.rank_id
  -- a service switch recorded at this cycle or before: history counts from it
  cross join lateral (
    select case when s.service_switch_at is not null and s.service_switch_at <= c.start_date then s.service_switch_at end as at,
           greatest(win_from, case when s.service_switch_at is not null and s.service_switch_at <= c.start_date
                                   then s.service_switch_at else win_from end) as from_day
  ) sw
  -- an academic (אקדמאי) in חובה is placed and measured with the קבע
  cross join lateral (select app.duty_service(coalesce((select cs.service from app.career_switch(s.career_start_date, c.start_date, c.end_date) cs),
                                     app.service_on(s.career_start_date, s.service_type, c.start_date)), r.balance_with_career) as v) svc
  cross join lateral (
    select case when s.parent_override is not null
                 and (s.parent_override_until is null or s.parent_override_until >= c.start_date)
                then s.parent_override else s.parent_status end as v
  ) parent
  left join lateral (
    select
      sum(a.normalized_points) filter (where a.role = 'performer' and a.status in ('assigned', 'done') or a.status = 'reserve_activated') as points,
      sum(a.weekend_units)     filter (where a.role = 'performer' and a.status in ('assigned', 'done') or a.status = 'reserve_activated') as weekends,
      count(*) filter (where a.role = 'reserve' and a.status in ('reserve_idle', 'reserve_activated', 'assigned')) as reserves
    from assignments a join slots sl on sl.id = a.slot_id
    where a.soldier_id = s.id
      and sl.starts_at >= sw.from_day::timestamp at time zone app.tz()
      and sl.starts_at <  c.start_date::timestamp at time zone app.tz()
  ) hist on true
  where s.is_active
    and (s.release_date is null or s.release_date >= c.start_date)
    and (s.enlistment_date is null or s.enlistment_date <= c.end_date);

  get diagnostics n = row_count;
  perform app.assign_fairness_groups(p_cycle);
  perform app.grant_opening_scores(p_cycle);
  perform app.grant_switch_scores(p_cycle);
  return n;
end $function$

;

CREATE OR REPLACE FUNCTION app.eligible_task_types(p_soldier uuid, p_on date DEFAULT CURRENT_DATE)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with s as (
    select so.*, r.sort_order as rank_order,
      app.duty_service(app.service_on(so.career_start_date, so.service_type, p_on), coalesce(r.balance_with_career, false)) as svc,
      coalesce(r.population_tags, '{}') as rank_tags
    from soldiers so
    left join ranks r on r.id = case when so.appointment_rank_id is not null
                                       and (so.appointment_rank_until is null or so.appointment_rank_until >= p_on)
                                      then so.appointment_rank_id else so.computed_rank_id end
    where so.id = p_soldier
  )
  select coalesce(array_agg(t.id order by t.name), '{}')
  from s cross join task_types t
  left join ranks rmin on rmin.id = t.rank_min_id
  left join ranks rmax on rmax.id = t.rank_max_id
  where t.is_active
    and (t.service_restriction = 'any' or s.svc::text = t.service_restriction)
    and (t.qualifying_duty or cardinality(t.eligible_populations) = 0
         or t.eligible_populations && (array[s.svc::text] || s.rank_tags))
    and (rmin.sort_order is null or coalesce(s.rank_order, 0) >= rmin.sort_order)
    and (rmax.sort_order is null or coalesce(s.rank_order, 0) <= rmax.sort_order)
    and (t.allowed_rank_ids is null or exists (select 1 from ranks r where r.id = any(t.allowed_rank_ids)
                                               and r.sort_order = coalesce(s.rank_order, 0)))
    and (t.gender is null or s.gender is not distinct from t.gender)
    and not (s.is_shachar and s.svc = 'mandatory' and not t.shachar_compatible)
    and not (t.shachar_only and not (s.is_shachar and s.svc = 'mandatory'))
$function$

;

CREATE OR REPLACE FUNCTION app.task_eligibility(p_soldier uuid, p_from date, p_to date)
 RETURNS TABLE(task_type_id uuid, name text, ok boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with s as (
    select so.*, r.sort_order as rank_order,
      app.duty_service(app.service_on(so.career_start_date, so.service_type, p_from), coalesce(r.balance_with_career, false)) as svc,
      coalesce(r.population_tags, '{}') as rank_tags
    from soldiers so
    left join ranks r on r.id = case when so.appointment_rank_id is not null
                                       and (so.appointment_rank_until is null or so.appointment_rank_until >= p_from)
                                      then so.appointment_rank_id else so.computed_rank_id end
    where so.id = p_soldier
  ),
  x as (
    select t.id, t.name,
      case
        when not (t.service_restriction = 'any' or s.svc::text = t.service_restriction)
          then case t.service_restriction when 'mandatory' then 'רק לחובה' when 'career' then 'רק לקבע' else 'סוג שירות' end
        when t.gender is not null and s.gender is distinct from t.gender
          then case t.gender when 'male' then 'רק לגברים' else 'רק לנשים' end
        when (rmin.sort_order is not null and coalesce(s.rank_order, 0) < rmin.sort_order)
          or (rmax.sort_order is not null and coalesce(s.rank_order, 0) > rmax.sort_order)
          or (t.allowed_rank_ids is not null and not exists (select 1 from ranks r where r.id = any(t.allowed_rank_ids)
                                                             and r.sort_order = coalesce(s.rank_order, 0)))
          then 'דרגה'
        when not t.qualifying_duty and cardinality(t.eligible_populations) > 0
             and not (t.eligible_populations && (array[s.svc::text] || s.rank_tags))
          then 'לא באוכלוסייה של המשימה'
        when s.is_shachar and s.svc = 'mandatory' and not t.shachar_compatible then 'שח״ר'
        when t.shachar_only and not (s.is_shachar and s.svc = 'mandatory') then 'רק לשח״ר'
        else (select coalesce(et.name, 'פטור') || ' עד ' || to_char(e.end_date, 'DD/MM')
              from exemptions e join exemption_types et on et.id = e.exemption_type_id
              where e.soldier_id = s.id and e.status = 'approved' and e.kind = 'partial'
                and e.start_date <= p_to and e.end_date >= p_from
                and t.id = any(coalesce(app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids), '{}'))
              order by e.end_date desc limit 1)
      end as reason
    from s cross join task_types t
    left join ranks rmin on rmin.id = t.rank_min_id
    left join ranks rmax on rmax.id = t.rank_max_id
    where t.is_active and t.category_id is not null
  )
  select x.id, x.name, x.reason is null, x.reason from x order by x.reason is not null, x.name
$function$

;

CREATE OR REPLACE FUNCTION app.grant_switch_scores(p_cycle uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c_start date;
  n int;
begin
  select start_date into c_start from cycles where id = p_cycle;

  -- service in the latest earlier cycle that has a snapshot of them
  create temp table _sw on commit drop as
    select sn.soldier_id, sn.fairness_group, sn.balance_population, prev.balance_population as prev_population, false as first
    from cycle_soldier_snapshot sn
    cross join lateral (
      select p.balance_population from cycle_soldier_snapshot p join cycles pc on pc.id = p.cycle_id
      where p.soldier_id = sn.soldier_id and pc.start_date < c_start
      order by pc.start_date desc limit 1
    ) prev
    join soldiers s on s.id = sn.soldier_id
    where sn.cycle_id = p_cycle and prev.balance_population is distinct from sn.balance_population
      and (s.opening_score_at is null or (s.opening_score_at at time zone app.tz())::date <> c_start);

  -- the first cycle in the system has nothing before it: the service on the day its opening score was
  -- given (the correction for this cycle; without one – the day before the cycle) decides. Given in the
  -- earlier service, the opening score is replaced by the new group's average.
  if not exists (select 1 from cycles where start_date < c_start) then
    insert into _sw
    select sn.soldier_id, sn.fairness_group, sn.balance_population, app.service_on(s.career_start_date, s.service_type, g.on_day)::text, true
    from cycle_soldier_snapshot sn
    join soldiers s on s.id = sn.soldier_id
    cross join lateral (
      select coalesce((select min((sa.created_at at time zone app.tz())::date) from score_adjustments sa
                        where sa.soldier_id = s.id and sa.effective_date >= c_start - 1 and sa.effective_date < c_start),
                      c_start - 1) as on_day
    ) g
    where sn.cycle_id = p_cycle
      -- entered קבע since the opening score – or an academic, measured with the קבע though in חובה
      and app.service_on(s.career_start_date, s.service_type, g.on_day)::text is distinct from sn.balance_population
      and (s.opening_score_at is null or (s.opening_score_at at time zone app.tz())::date <> c_start)
      and sn.soldier_id not in (select soldier_id from _sw);
  end if;

  -- a switch recorded for this cycle that no longer holds (the dates were fixed): forget it
  update soldiers s set service_switch_at = null, service_switch_score = null, service_switch_to = null,
                        service_switch_drops_correction = false
   where s.service_switch_at = c_start and s.id not in (select soldier_id from _sw)
     and s.id in (select soldier_id from cycle_soldier_snapshot where cycle_id = p_cycle);

  create temp table _avg on commit drop as
    select w.soldier_id,
           round(coalesce(
             (select avg(o.baseline_score) from cycle_soldier_snapshot o join soldiers os on os.id = o.soldier_id
               where o.cycle_id = p_cycle and o.fairness_group = w.fairness_group
                 and o.soldier_id not in (select soldier_id from _sw)
                 and (os.opening_score_at is null or (os.opening_score_at at time zone app.tz())::date <> c_start)),
             (select avg(o.baseline_score) from cycle_soldier_snapshot o join soldiers os on os.id = o.soldier_id
               where o.cycle_id = p_cycle and o.balance_population = w.balance_population
                 and o.soldier_id not in (select soldier_id from _sw)
                 and (os.opening_score_at is null or (os.opening_score_at at time zone app.tz())::date <> c_start)),
             0), 2) as score
    from _sw w;

  update soldiers s set service_switch_at = c_start, service_switch_score = a.score, service_switch_to = w.balance_population,
                        service_switch_drops_correction = w.first
  from _avg a join _sw w on w.soldier_id = a.soldier_id
  where s.id = a.soldier_id;
  get diagnostics n = row_count;

  -- the snapshot: the average, plus a correction given for this cycle (not in the first cycle: there it is the opening score)
  update cycle_soldier_snapshot sn
     set baseline_score = a.score + case when w.first then 0 else coalesce((select sum(points) from score_adjustments sa
                                               where sa.soldier_id = sn.soldier_id and sa.effective_date >= c_start - 1
                                                 and sa.effective_date < c_start), 0) end
    from _avg a join _sw w on w.soldier_id = a.soldier_id
   where sn.cycle_id = p_cycle and sn.soldier_id = a.soldier_id;
  drop table _sw; drop table _avg;
  return n;
end $function$

;

CREATE OR REPLACE FUNCTION public.my_profile()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  sid uuid := app.my_soldier();
  so soldiers;
  c cycles;
  sn cycle_soldier_snapshot;
  win_from date;
  today date := (now() at time zone app.tz())::date;
  rk ranks;
  out jsonb;
begin
  if sid is null then return null; end if;
  select * into so from soldiers where id = sid;
  -- the cycle that matters now: the one we're in, else the next one
  select * into c from cycles where end_date >= today order by start_date limit 1;
  select * into rk from ranks where id = case when so.appointment_rank_id is not null
                                                and (so.appointment_rank_until is null or so.appointment_rank_until >= today)
                                               then so.appointment_rank_id else so.computed_rank_id end;
  out := jsonb_build_object(
    'full_name', so.full_name,
    'gaf', (select name from org_units where id = so.gaf_id),
    'rank', rk.name,
    'appointed', so.appointment_rank_id is not null and (so.appointment_rank_until is null or so.appointment_rank_until >= today),
    'phone', so.phone,
    'service', app.service_on(so.career_start_date, so.service_type, today),
    'career_start_date', so.career_start_date,
    'enlistment_date', so.enlistment_date,
    'release_date', so.release_date,
    'unit_join_date', so.unit_join_date,
    'grace_until', case when so.unit_join_date is not null
                         and so.unit_join_date + coalesce((app.setting('grace_days') #>> '{}')::int, 0) > today
                        then so.unit_join_date + coalesce((app.setting('grace_days') #>> '{}')::int, 0) - 1 end,
    'tash_level', coalesce(so.tash_level, 0),
    'home_nightly', so.home_nightly,
    'parent', case when so.parent_override is not null and (so.parent_override_until is null or so.parent_override_until >= today)
                   then so.parent_override else so.parent_status end,
    'shachar', so.is_shachar and app.service_on(so.career_start_date, so.service_type, today) = 'mandatory',
    'second_role_signed_at', so.second_role_signed_at,
    'relief', (select jsonb_build_object('name', lr.name, 'factor', lr.factor, 'until', sl.valid_to)
               from soldier_load_roles sl join load_roles lr on lr.id = sl.load_role_id
               where sl.soldier_id = sid and sl.valid_from <= today and (sl.valid_to is null or sl.valid_to >= today)
               order by lr.factor limit 1),
    'range_valid_until', so.range_valid_until,
    'away', coalesce((select jsonb_agg(jsonb_build_object('kind', 'exemption', 'name', et.name, 'from', e.start_date, 'to', e.end_date,
                                                          'status', e.status, 'partial', e.kind = 'partial') order by e.start_date)
                      from exemptions e join exemption_types et on et.id = e.exemption_type_id
                      where e.soldier_id = sid and e.status in ('pending', 'approved') and e.end_date >= today), '[]')
          || coalesce((select jsonb_agg(jsonb_build_object('kind', 'absence', 'name', at.name,
                                                           'from', (a.starts_at at time zone app.tz())::date,
                                                           'to', ((a.ends_at - interval '1 microsecond') at time zone app.tz())::date,
                                                           'status', 'approved', 'partial', false) order by a.starts_at)
                       from absences a left join absence_types at on at.id = a.absence_type_id
                       where a.soldier_id = sid and a.status = 'active'
                         and ((a.ends_at - interval '1 microsecond') at time zone app.tz())::date >= today), '[]'),
    'fixes', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'field', f.field, 'requested', f.requested, 'status', f.status,
                                                           'reply', f.reply, 'created_at', f.created_at, 'handled_at', f.handled_at)
                                        order by f.created_at desc)
                       from profile_fix_requests f
                       where f.soldier_id = sid and (f.status = 'open' or f.handled_at > now() - interval '30 days')), '[]'));

  if c.id is null then return out; end if;
  out := out || jsonb_build_object(
    'cycle', jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                'published', c.status in ('published', 'closed')),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('name', e.name, 'ok', e.ok, 'reason', e.reason))
                       from app.task_eligibility(sid, greatest(c.start_date, today), c.end_date) e), '[]'));

  select * into sn from cycle_soldier_snapshot where cycle_id = c.id and soldier_id = sid;
  if sn.soldier_id is null then return out; end if;
  win_from := c.start_date - make_interval(months => (app.setting('score_window_months') #>> '{}')::int);
  out := out || jsonb_build_object('score', jsonb_build_object(
    'earlier', sn.baseline_score,
    'group', coalesce(sn.fairness_label, case sn.balance_population when 'career' then 'קבע' else 'חובה' end),
    'population', sn.balance_population,
    'group_size', (select count(*) from cycle_soldier_snapshot o where o.cycle_id = c.id
                     and o.fairness_group is not distinct from sn.fairness_group and o.balance_population = sn.balance_population),
    'group_avg', (select round(avg(o.baseline_score), 1) from cycle_soldier_snapshot o where o.cycle_id = c.id
                    and o.fairness_group is not distinct from sn.fairness_group and o.balance_population = sn.balance_population),
    'switch', case when so.service_switch_at is not null and so.service_switch_at <= c.start_date and so.service_switch_at >= win_from
                   then jsonb_build_object('at', so.service_switch_at, 'to', so.service_switch_to, 'score', so.service_switch_score) end,
    'opening', case when so.opening_score_at >= win_from and (so.service_switch_at is null or so.opening_score_at >= so.service_switch_at)
                    then so.opening_score end,
    'corrections', coalesce((select jsonb_agg(jsonb_build_object('points', sa.points, 'note', sa.note, 'at', sa.created_at,
                                                                 'by', (select username from app_users u where u.id = sa.created_by))
                                              order by sa.created_at)
                             from score_adjustments sa
                             where sa.soldier_id = sid and sa.reason = 'manual'
                               and sa.effective_date >= coalesce(case when so.service_switch_at <= c.start_date then so.service_switch_at - 1 end, win_from)
                               and sa.effective_date < c.start_date), '[]'),
    -- only what's on a published board counts for the employee to see
    'cycle_points', case when c.status in ('published', 'closed') then
        (select coalesce(sum(a.normalized_points), 0) from assignments a join slots sl on sl.id = a.slot_id
          where sl.cycle_id = c.id and a.soldier_id = sid
            and (a.role = 'performer' and a.status in ('assigned', 'done') or a.status = 'reserve_activated')) end,
    'cycle_duties', case when c.status in ('published', 'closed') then
        (select count(*) from assignments a join slots sl on sl.id = a.slot_id
          where sl.cycle_id = c.id and a.soldier_id = sid
            and (a.role = 'performer' and a.status in ('assigned', 'done') or a.status = 'reserve_activated')) end));
  return out;
end $function$

;
