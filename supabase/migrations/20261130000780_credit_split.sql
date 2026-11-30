-- 2.86.0: the availability credit shown apart from the duty points.
-- The score itself doesn't change; the snapshot keeps which part of the baseline is credit.

alter table cycle_soldier_snapshot add column if not exists baseline_credit numeric not null default 0;

-- existing snapshots: the credits of earlier published cycles inside the score window
-- (after a service switch, from the switch day)
update cycle_soldier_snapshot sn
   set baseline_credit = coalesce((
     select sum(cc.points) from cycle_credits cc join cycles pc on pc.id = cc.cycle_id
      where cc.soldier_id = sn.soldier_id and pc.status in ('published', 'closed')
        and pc.start_date < c.start_date
        and pc.start_date >= greatest((c.start_date - make_interval(months => (app.setting('score_window_months') #>> '{}')::int))::date,
                                      case when s.service_switch_at <= c.start_date then s.service_switch_at end)), 0)
  from cycles c, soldiers s
 where c.id = sn.cycle_id and s.id = sn.soldier_id;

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
    is_parent, qualifies_day_only, is_shachar, baseline_score, baseline_credit, baseline_weekends, baseline_reserves)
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
    -- of the baseline: the availability credits (2.86) – shown apart from the duty points
    coalesce((select sum(cc.points) from cycle_credits cc join cycles pc on pc.id = cc.cycle_id
                  where cc.soldier_id = s.id and pc.status in ('published', 'closed')
                    and pc.start_date >= sw.from_day and pc.start_date < c.start_date), 0),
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
    -- of it: availability credits of earlier cycles (2.86) – shown apart from the duty points
    'earlier_credit', sn.baseline_credit,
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
    'cycle_credit', case when c.status in ('published', 'closed') then
        (select cc.points from cycle_credits cc where cc.cycle_id = c.id and cc.soldier_id = sid) end,
    'cycle_credit_days', case when c.status in ('published', 'closed') then
        (select cc.days from cycle_credits cc where cc.cycle_id = c.id and cc.soldier_id = sid) end,
    'cycle_duties', case when c.status in ('published', 'closed') then
        (select count(*) from assignments a join slots sl on sl.id = a.slot_id
          where sl.cycle_id = c.id and a.soldier_id = sid
            and (a.role = 'performer' and a.status in ('assigned', 'done') or a.status = 'reserve_activated')) end));
  return out;
end $function$

;

drop function if exists public.my_scores();
CREATE OR REPLACE FUNCTION public.my_scores()
 RETURNS TABLE(cycle_id uuid, cycle_name text, start_date date, end_date date, duties integer, points numeric, credit numeric,
               group_label text, group_size integer, group_mean numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with me as (select app.my_soldier() as id),
  pts as (
    select sn.cycle_id, sn.soldier_id, sn.fairness_group,
           coalesce(sum(a.normalized_points) filter (where app.performs(a.role, a.status)), 0) as points,
           count(a.id) filter (where app.performs(a.role, a.status))::int as duties
    from cycle_soldier_snapshot sn
    join cycles c on c.id = sn.cycle_id and c.status in ('published', 'closed')
    left join slots sl on sl.cycle_id = sn.cycle_id and sl.cancelled_at is null
    left join assignments a on a.slot_id = sl.id and a.soldier_id = sn.soldier_id
                           and a.status not in ('draft', 'dropped', 'swapped_out', 'cancelled_approved')
    group by sn.cycle_id, sn.soldier_id, sn.fairness_group
  )
  select c.id, c.name, c.start_date, c.end_date, mine.duties, mine.points,
         (select cc.points from cycle_credits cc where cc.cycle_id = c.id and cc.soldier_id = mine.soldier_id),
         (select sn.fairness_label from cycle_soldier_snapshot sn where sn.cycle_id = c.id and sn.soldier_id = mine.soldier_id),
         (select count(*)::int from pts p where p.cycle_id = c.id and p.fairness_group is not distinct from mine.fairness_group),
         (select round(avg(p.points), 2) from pts p where p.cycle_id = c.id and p.fairness_group is not distinct from mine.fairness_group)
  from pts mine join cycles c on c.id = mine.cycle_id
  where mine.soldier_id = (select id from me)
  order by c.start_date desc
$function$;
revoke execute on function public.my_scores() from anon, public;
grant execute on function public.my_scores() to authenticated;
