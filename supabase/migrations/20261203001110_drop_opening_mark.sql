-- 3.0.4: the mark "the opening score is from before he was an officer" (3.0.3) is gone – a one-off of the
-- first cycle, fixed by hand with a score correction. Back to 3.0.1: an officer's score is kept.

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
    select sn.soldier_id, sn.fairness_group, sn.balance_population, app.duty_service(app.service_on(s.career_start_date, s.service_type, g.on_day), r.balance_with_career)::text, true
    from cycle_soldier_snapshot sn
    join soldiers s on s.id = sn.soldier_id
    -- an officer's opening score is on the קבע's scale already (3.0.1)
    left join ranks r on r.id = sn.rank_id
    cross join lateral (
      select coalesce((select min((sa.created_at at time zone app.tz())::date) from score_adjustments sa
                        where sa.soldier_id = s.id and sa.effective_date >= c_start - 1 and sa.effective_date < c_start),
                      c_start - 1) as on_day
    ) g
    where sn.cycle_id = p_cycle
      -- entered קבע since the opening score – or an academic, measured with the קבע though in חובה
      and app.duty_service(app.service_on(s.career_start_date, s.service_type, g.on_day), r.balance_with_career)::text is distinct from sn.balance_population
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
end $function$;

alter table soldiers drop column if exists opening_on_mandatory_scale;
