-- 3.6.4 – repairing a published board without unpublishing it.
--
-- A change after publishing (a rank taken off a task, an exemption…) can leave published assignments
-- that no longer hold ("שיבוצים שכבר לא חוקיים"). Until now: unpublish and run again, or fix each by
-- hand. Now:
--   request_repair(cycle, assignments) – a run that keeps the whole published board fixed except those
--     assignments; their seats are open, the engine fills them. Nobody moves yet: the new people are
--     draft rows, the old ones stay assigned.
--   repair_preview(cycle) – who goes out, who comes in (or "no replacement found").
--   publish_repair(cycle) – the old ones are taken off (with the reason, they are told), the new ones go
--     on the board (they are told, and acknowledge as usual). Duties added meanwhile go up with it.
--   discard_repair(cycle) – the proposal goes, the board stays as it was.

CREATE OR REPLACE FUNCTION app.build_solver_input_base(p_cycle uuid, p_kind job_kind DEFAULT 'full'::job_kind)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c        cycles;
  c_from   timestamptz;
  c_to     timestamptz;
  doc      jsonb;
  last_day date;
begin
  perform app.require_staff();
  select * into c from cycles where id = p_cycle;
  if not found then raise exception 'cycle % not found', p_cycle; end if;
  if not exists (select 1 from cycle_soldier_snapshot where cycle_id = p_cycle) then
    raise exception 'cycle % has no snapshot – run snapshot_cycle first', p_cycle;
  end if;
  c_from := c.start_date::timestamp at time zone app.tz();
  c_to   := (c.end_date + 1)::timestamp at time zone app.tz();
  -- an assumed-valid range covers every slot of the cycle, also one that ends after the cycle
  select greatest(c.end_date, max((sl.ends_at at time zone app.tz())::date)) into last_day
  from slots sl where sl.cycle_id = p_cycle and sl.cancelled_at is null;
  last_day := coalesce(last_day, c.end_date);

  doc := jsonb_build_object(
    'cycle_id',    p_cycle::text,
    'cycle_start', c.start_date,
    'cycle_end',   c.end_date,

    'task_types', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id::text, 'name', t.name, 'weight', t.weight, 'min_rest_hours', t.min_rest_hours,
        'service_restriction', t.service_restriction, 'requires_weapon', t.requires_weapon,
        'is_weekend_type', t.is_weekend_type, 'includes_holidays', t.includes_holidays, 'shachar_compatible', t.shachar_compatible, 'shachar_only', t.shachar_only, 'second_role_allowed', t.second_role_allowed, 'tash_rule', t.tash_rule,
        'qualifying_duty', t.qualifying_duty, 'eligible_populations', to_jsonb(t.eligible_populations),
        'rank_min', rmin.sort_order, 'rank_max', rmax.sort_order, 'gender', t.gender,
        'allowed_ranks', (select jsonb_agg(distinct r.sort_order) from ranks r where r.id = any(t.allowed_rank_ids)),
        'allowed_rank_ids', to_jsonb(t.allowed_rank_ids::text[]),
        'category_id', t.category_id::text) order by t.code)
      from task_types t
      left join ranks rmin on rmin.id = t.rank_min_id
      left join ranks rmax on rmax.id = t.rank_max_id
      where t.id in (select task_type_id from slots where cycle_id = p_cycle)), '[]'),

    'soldiers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id::text, 'gaf_id', s.gaf_id::text, 'service_type', sn.service_type,
        'rank_order', coalesce(sn.rank_order, 0), 'rank_id', sn.rank_id::text, 'populations', to_jsonb(sn.populations),
        'gender', s.gender,
        -- entering career mid-cycle narrows his service to his part of the cycle
        'enlistment_date', case when cs.service = 'career' then greatest(s.enlistment_date, cs.off_to + 1) else s.enlistment_date end,
        'release_date', case when cs.service = 'mandatory' then least(s.release_date, cs.off_from - 1) else s.release_date end,
        'unit_join_date', s.unit_join_date,
        -- 2.89: the range never keeps him off armed duties (an expired one: he is told to complete it)
        'range_valid_until', last_day,
        'is_shachar', sn.is_shachar, 'qualifies_day_only', sn.qualifies_day_only,
        'second_role_from', s.second_role_signed_at,
        'home_nightly', app.home_nightly_on(s, c.start_date), 'tash_level', s.tash_level,
        'recent_holiday', exists (select 1 from app.holiday_duties(c.start_date - 365, c.start_date - 1) h where h.soldier_id = s.id),
        'balance_population', sn.balance_population, 'baseline_score', sn.baseline_score,
        'fairness_group', sn.fairness_group,
        'credit_periods', app.credit_periods(s, c.start_date, last_day),
        'baseline_weekends', sn.baseline_weekends, 'baseline_reserves', sn.baseline_reserves,
        'load_roles', coalesce((
          select jsonb_agg(jsonb_build_object('factor', lr.factor, 'valid_from', slr.valid_from, 'valid_to', slr.valid_to))
          from soldier_load_roles slr join load_roles lr on lr.id = slr.load_role_id
          where slr.soldier_id = s.id
            and slr.valid_from <= c.end_date and (slr.valid_to is null or slr.valid_to >= c.start_date)), '[]')
        ) order by s.id)
      from cycle_soldier_snapshot sn join soldiers s on s.id = sn.soldier_id
      left join lateral app.career_switch(app.career_split(s.id, s.career_start_date, c.start_date), c.start_date, c.end_date) cs on true
      where sn.cycle_id = p_cycle), '[]'),

    'slots', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sl.id::text, 'task_type_id', sl.task_type_id::text,
        'starts_at', app.local_ts(sl.starts_at), 'ends_at', app.local_ts(sl.ends_at),
        'performers_needed', sl.performers_needed, 'reserves_needed', sl.reserves_needed,
        'rank_min', rmin.sort_order, 'rank_max', rmax.sort_order, 'gender', sl.gender,
        'allowed_ranks', (select jsonb_agg(distinct r.sort_order) from ranks r where r.id = any(sl.allowed_rank_ids)),
        'allowed_rank_ids', to_jsonb(sl.allowed_rank_ids::text[]),
        'prefer_home_nightly', sl.prefer_home_nightly,
        'daily_hours', sl.daily_hours,
        'briefing_at', case when sl.briefing_at is not null then app.local_ts(sl.briefing_at) end,
        'is_penalty', sl.is_penalty_slot, 'penalty_soldier_id', pen.soldier_id::text,
        'is_surprise', sl.is_surprise,
        'fixed_points', sl.fixed_points
        ) order by sl.starts_at, sl.id)
      from slots sl
      left join ranks rmin on rmin.id = sl.rank_min_id
      left join ranks rmax on rmax.id = sl.rank_max_id
      left join penalties pen on pen.id = sl.penalty_id and pen.target_type = 'soldier'
      where sl.cycle_id = p_cycle and sl.cancelled_at is null), '[]'),

    'settings', jsonb_build_object(
      'night_window',       app.setting('night_window'),
      -- the engine uses Python weekdays (Monday = 0); settings use ISO (Monday = 1)
      'weekend_weekdays',   (select jsonb_agg(x::int - 1) from jsonb_array_elements_text(app.setting('weekend_weekdays')) x),
      'grace_days',         app.setting('grace_days'),
      'duty_cap_per_month', app.setting('duty_cap_per_month'),
      'weights',            app.setting('solver_weights'),
      'time_limit_seconds', app.setting('solver_time_limit_seconds'),
      'workers',            4,
      'surprise_multiplier', coalesce(app.setting('surprise_multiplier'), '1'),
      -- user-defined multipliers (the highest that applies wins) and the day types they look at
      'multipliers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', m.name, 'value', m.value, 'day_types', to_jsonb(m.day_types),
          -- Python weekdays (Monday = 0)
          'weekdays', (select coalesce(jsonb_agg(w - 1), '[]') from unnest(m.weekdays) w),
          'time_window', m.time_window, 'date_from', m.date_from, 'date_to', m.date_to,
          'skip_shabbat_types', m.skip_shabbat_types,
          'holidays', to_jsonb(m.holidays), 'holiday_kinds', to_jsonb(m.holiday_kinds)) order by m.sort_order, m.name)
        from score_multipliers m where m.is_active), '[]'),
      'day_types', coalesce((
        select jsonb_object_agg(day::text, day_type) from calendar_days
        where day between c.start_date - 1 and c.end_date + 7), '{}'),
      -- which holiday a day belongs to, and which day of it (eve / the holiday / חול המועד)
      'day_holidays', coalesce((
        select jsonb_object_agg(day::text, jsonb_build_array(holiday, holiday_kind)) from calendar_days
        where holiday is not null and day between c.start_date - 1 and c.end_date + 7), '{}')),

    'holidays', coalesce((
      select jsonb_agg(day order by day) from calendar_days
      where day_type in (select code from day_types where counts_as_holiday) and day between c.start_date - 1 and c.end_date + 1), '[]'),

    -- An exemption excludes the duties its type maps to, or the narrower list entered for it;
    -- a type with no mapping excludes everything. A qualifying exemption (ממלכ"ת יום only)
    -- is not an exclusion: its effect is in the snapshot (qualifies_day_only).
    'exemptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'soldier_id', e.soldier_id::text, 'start_date', e.start_date, 'end_date', e.end_date,
        'excluded_task_type_ids', (select to_jsonb(array_agg(x::text)) from unnest(app.exemption_scope(e.exemption_type_id, e.excluded_task_type_ids)) x),
        'restricted_hours', e.restricted_hours,
        'qualifies_task_type_ids', coalesce((
          select jsonb_agg(d.task_type_id::text order by d.task_type_id) from exemption_type_duties d
          where d.exemption_type_id = e.exemption_type_id and d.effect = 'qualifies'), '[]')))
      from exemptions e join exemption_types et on et.id = e.exemption_type_id
      where e.status = 'approved' and not et.qualifies_day_only
        and e.start_date <= c.end_date and e.end_date >= c.start_date
        and e.soldier_id in (select soldier_id from cycle_soldier_snapshot where cycle_id = p_cycle)), '[]'),

    'absences', coalesce((
      select jsonb_agg(jsonb_build_object(
        'soldier_id', a.soldier_id::text, 'starts_at', app.local_ts(a.starts_at), 'ends_at', app.local_ts(a.ends_at)))
      from absences a
      where a.status = 'active' and a.starts_at < c_to and a.ends_at > c_from), '[]'),

    'date_blocks', coalesce((
      select jsonb_agg(jsonb_build_object('soldier_id', b.soldier_id::text, 'date', b.day))
      from date_blocks b where b.status = 'active' and b.day between c.start_date and c.end_date), '[]'),

    'personal_constraints', coalesce((
      select jsonb_agg(jsonb_build_object(
        'soldier_id', pc.soldier_id::text, 'task_type_id', pc.task_type_id::text,
        'time_window', pc.time_window, 'valid_until', pc.valid_until))
      from personal_constraints pc where pc.valid_until is null or pc.valid_until >= c.start_date), '[]'),

    -- Kept as they are: manual locks always; in stability mode every published assignment too.
    'fixed', coalesce((
      -- an activated reserve holds the slot as its performer; the performer it replaced is not
      -- kept on the slot (it already counts its days), so the engine can propose a new reserve
      select jsonb_agg(jsonb_build_object('slot_id', a.slot_id::text, 'soldier_id', a.soldier_id::text,
                                          'role', case when a.status = 'reserve_activated' then 'performer' else a.role::text end))
      from assignments a join slots sl on sl.id = a.slot_id
      where sl.cycle_id = p_cycle and sl.cancelled_at is null
        and a.status not in ('dropped', 'cancelled_approved', 'swapped_out')
        and not (a.role = 'performer' and exists (select 1 from assignments x where x.slot_id = a.slot_id
                                                   and x.status = 'reserve_activated' and x.replaced_assignment_id = a.id))
        and (a.source = 'manual' or (p_kind::text in ('stability', 'repair') and a.status <> 'draft'))
        -- a repair (3.6.4) frees the seats of the assignments that no longer hold – nothing else
        and not (p_kind::text = 'repair'
                 and a.id = any(coalesce(string_to_array(nullif(current_setting('app.repair_ids', true), ''), ',')::uuid[], '{}')))), '[]'),

    -- An update run starts from the current draft: the engine's own draft assignments, which it
    -- keeps where they still hold and repairs where they no longer do.
    'start', case when p_kind = 'update' then coalesce((
      select jsonb_agg(jsonb_build_object('slot_id', a.slot_id::text, 'soldier_id', a.soldier_id::text, 'role', a.role::text))
      from assignments a join slots sl on sl.id = a.slot_id
      where sl.cycle_id = p_cycle and sl.cancelled_at is null
        and a.status = 'draft' and a.source = 'solver' and a.role in ('performer', 'reserve')), '[]'::jsonb)
      else '[]'::jsonb end,

    -- Duties from other cycles that reach into this one (rest included).
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object(
        'soldier_id', a.soldier_id::text,
        'starts_at', app.local_ts(sl.starts_at),
        'ends_at',   app.local_ts(sl.ends_at + make_interval(hours => t.min_rest_hours))))
      from assignments a join slots sl on sl.id = a.slot_id join task_types t on t.id = sl.task_type_id
      where sl.cycle_id <> p_cycle and sl.cancelled_at is null
        and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out')
        and sl.starts_at < c_to
        and sl.ends_at + make_interval(hours => t.min_rest_hours) > c_from), '[]')
  );
  return doc;
end $function$;

CREATE OR REPLACE FUNCTION public.request_schedule(p_cycle uuid, p_kind job_kind DEFAULT 'full'::job_kind)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  job_id uuid;
begin
  perform app.require_staff();
  if p_kind in ('full', 'update') and exists (select 1 from cycles where id = p_cycle and status in ('published', 'closed')) then
    raise exception 'the cycle is published – a full run would ignore the published board; changes go through day-to-day management';
  end if;
  if p_kind::text = 'repair' and coalesce(current_setting('app.repair_ids', true), '') = '' then
    raise exception 'תיקון רץ דרך request_repair';
  end if;
  if exists (select 1 from schedule_jobs where cycle_id = p_cycle and status in ('queued', 'running')) then
    raise exception 'a scheduling run is already in progress for this cycle';
  end if;
  -- the potential as it stands now: settings, exemptions and personnel may have changed
  if p_kind in ('full', 'update') then
    perform public.compute_potential(p_cycle);
  elsif not exists (select 1 from cycle_soldier_snapshot where cycle_id = p_cycle) then
    perform public.snapshot_cycle(p_cycle);
  end if;
  insert into schedule_jobs (cycle_id, kind, input, requested_by)
  values (p_cycle, p_kind, public.build_solver_input(p_cycle, p_kind), auth.uid())
  returning id into job_id;
  update cycles set status = 'scheduling' where id = p_cycle and status in ('draft', 'loading', 'collecting', 'approving', 'potential', 'slots', 'review', 'scheduling');
  return job_id;
end $function$;

create or replace function public.request_repair(p_cycle uuid, p_assignments uuid[]) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ids uuid[];
  job_id uuid;
begin
  perform app.require_staff();
  if not exists (select 1 from cycles where id = p_cycle and status = 'published') then
    raise exception 'תיקון בלי ביטול פרסום – רק במחזור שפורסם';
  end if;
  if exists (select 1 from schedule_jobs where cycle_id = p_cycle and status in ('queued', 'running')) then
    raise exception 'a scheduling run is already in progress for this cycle';
  end if;
  -- only what is still not valid, on a duty that has not started
  select array_agg(distinct i.assignment_id) into ids
  from public.draft_invalid(p_cycle, array(select a.slot_id from assignments a where a.id = any(p_assignments))) i
  join assignments a on a.id = i.assignment_id
  join slots sl on sl.id = a.slot_id
  where i.assignment_id = any(p_assignments) and sl.starts_at > now()
    and ((a.role = 'performer' and a.status = 'assigned') or (a.role = 'reserve' and a.status = 'reserve_idle'));
  if ids is null then raise exception 'אין שיבוצים לתיקון – כולם כבר תקינים או שהמשימה התחילה'; end if;
  if not exists (select 1 from cycle_soldier_snapshot where cycle_id = p_cycle) then
    perform public.snapshot_cycle(p_cycle);
  end if;
  perform set_config('app.repair_ids', array_to_string(ids, ','), true);
  insert into schedule_jobs (cycle_id, kind, params, input, requested_by)
  values (p_cycle, 'repair', jsonb_build_object('repair', to_jsonb(ids)), public.build_solver_input(p_cycle, 'repair'), auth.uid())
  returning id into job_id;
  perform set_config('app.repair_ids', '', true);
  return job_id;
end $$;

-- The repair waiting for a decision: the last finished repair run of the cycle, not yet published or
-- discarded.
create or replace function app.open_repair(p_cycle uuid) returns schedule_jobs
language sql stable security definer set search_path = public, pg_temp as $$
  select j.* from schedule_jobs j
  where j.cycle_id = p_cycle and j.kind::text = 'repair' and j.status = 'done' and not (j.params ? 'closed')
    and not exists (select 1 from schedule_jobs k where k.cycle_id = p_cycle and k.created_at > j.created_at
                      and k.kind::text in ('full', 'update', 'stability', 'repair') and k.status = 'done')
  order by j.created_at desc limit 1
$$;

create or replace function public.repair_preview(p_cycle uuid)
returns table (slot_id uuid, starts_at timestamptz, ends_at timestamptz, task_name text, role text,
               old_assignment uuid, old_soldier uuid, old_name text, new_assignment uuid, new_soldier uuid, new_name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare j schedule_jobs;
begin
  perform app.require_staff();
  j := app.open_repair(p_cycle);
  if j.id is null then return; end if;
  return query
  with olds as (
    select a.*, row_number() over (partition by a.slot_id, a.role order by a.created_at, a.id) as n
    from assignments a
    where a.id in (select (x #>> '{}')::uuid from jsonb_array_elements(j.params -> 'repair') x)
      and ((a.role = 'performer' and a.status = 'assigned') or (a.role = 'reserve' and a.status = 'reserve_idle'))
  ), news as (
    select d.*, row_number() over (partition by d.slot_id, d.role order by d.created_at, d.id) as n
    from assignments d
    where d.status = 'draft' and d.source = 'solver' and d.slot_id in (select o.slot_id from olds o)
  )
  select sl.id, sl.starts_at, sl.ends_at, coalesce(sl.special_name, t.name), o.role::text,
         o.id, o.soldier_id, so.full_name, nw.id, nw.soldier_id, sn.full_name
  from olds o
  join slots sl on sl.id = o.slot_id
  join task_types t on t.id = sl.task_type_id
  join soldiers so on so.id = o.soldier_id
  left join news nw on nw.slot_id = o.slot_id and nw.role = o.role and nw.n = o.n
  left join soldiers sn on sn.id = nw.soldier_id
  order by sl.starts_at, o.role, so.full_name;
end $$;

create or replace function public.publish_repair(p_cycle uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j schedule_jobs;
  r record;
  n int := 0;
begin
  perform app.require_staff();
  j := app.open_repair(p_cycle);
  if j.id is null then raise exception 'אין תיקון שממתין לאישור'; end if;
  for r in select * from public.repair_preview(p_cycle) p where p.new_assignment is not null loop
    update assignments set paired_assignment_id = null where paired_assignment_id = r.old_assignment;
    update assignments set status = 'dropped', manual_reason = 'תיקון שיבוץ – לא עומד בתנאי המשימה'
    where id = r.old_assignment;
    insert into audit_log (actor_user_id, action, entity_type, entity_id, before, after)
    values (auth.uid(), 'repair_published', 'assignments', r.old_assignment::text,
            jsonb_build_object('soldier_id', r.old_soldier), jsonb_build_object('soldier_id', r.new_soldier, 'job', j.id));
    n := n + 1;
  end loop;
  perform public.publish_additions(p_cycle);
  -- reserves whose performer went: paired again with the slot's performer, same frame first
  update assignments res set paired_assignment_id = (
    select p.id from assignments p
    where p.slot_id = res.slot_id and p.role = 'performer'
      and p.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out')
    order by (p.gaf_id = res.gaf_id) desc, p.created_at
    limit 1)
  from slots sl
  where sl.id = res.slot_id and sl.cycle_id = p_cycle and res.role = 'reserve'
    and res.status = 'reserve_idle' and res.paired_assignment_id is null;
  update schedule_jobs set params = params || jsonb_build_object('closed', 'published', 'closed_at', now(), 'replaced', n)
  where id = j.id;
  return n;
end $$;

create or replace function public.discard_repair(p_cycle uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j schedule_jobs;
begin
  perform app.require_staff();
  j := app.open_repair(p_cycle);
  if j.id is null then return; end if;
  delete from assignments d
  where d.status = 'draft' and d.source = 'solver'
    and d.slot_id in (select a.slot_id from assignments a
                      where a.id in (select (x #>> '{}')::uuid from jsonb_array_elements(j.params -> 'repair') x));
  update schedule_jobs set params = params || jsonb_build_object('closed', 'discarded', 'closed_at', now())
  where id = j.id;
end $$;

revoke execute on function public.request_repair(uuid, uuid[]), public.repair_preview(uuid),
  public.publish_repair(uuid), public.discard_repair(uuid) from anon, public;
grant execute on function public.request_repair(uuid, uuid[]), public.repair_preview(uuid),
  public.publish_repair(uuid), public.discard_repair(uuid) to authenticated;
