-- 2.91.0: an "אחר" absence longer than its 7 days is no longer refused – it waits for אחראי השיבוצים.
-- Until it is approved it does not exist for the schedule (every place that reads absences takes
-- only status 'active'). Entered by the staff for someone else – approved on entry.

alter table absences drop constraint if exists absences_status_check;
alter table absences add constraint absences_status_check check (status in ('active', 'pending', 'rejected', 'cancelled'));
alter table absences add column if not exists decided_by uuid references app_users(id),
                     add column if not exists decided_at timestamptz,
                     add column if not exists decision_reason text;

-- a type whose cap may be passed with approval
alter table absence_types add column if not exists approval_over_max boolean not null default false;
update absence_types set approval_over_max = true where name = 'אחר';

create or replace function app.absence_max_days() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare t absence_types;
        days int;
begin
  select * into t from absence_types where id = new.absence_type_id;
  -- the days it covers, the last one included (it ends at midnight after it)
  days := (new.ends_at at time zone app.tz())::date - (new.starts_at at time zone app.tz())::date;
  if t.max_days is null or days <= t.max_days then
    -- shortened back into the cap: nothing left to approve
    if new.status = 'pending' then new.status := 'active'; end if;
    return new;
  end if;
  if not t.approval_over_max then
    raise exception 'היעדרות מסוג "%" – עד % ימים (ביקשת %)', t.name, t.max_days, days;
  end if;
  if new.status not in ('active', 'pending') then return new; end if;
  if app.is_staff() and new.soldier_id is distinct from app.my_own_soldier() then
    -- the staff entered (or stretched) it: approved by entering it
    if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active' or days > old.ends_at::date - old.starts_at::date or new.decided_by is null) then
      new.decided_by := auth.uid();
      new.decided_at := now();
    end if;
  else
    -- his own: waits, also when an approved one is stretched
    new.status := 'pending';
    new.decided_by := null;
    new.decided_at := null;
  end if;
  return new;
end $$;

-- approve (pending → active) or reject (pending → rejected) – only the staff, never his own
create or replace function app.absence_decide() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.status = 'pending' and new.status in ('active', 'rejected') then
    if auth.uid() is not null and new.soldier_id = app.my_own_soldier() then
      raise exception 'זו בקשה שלך – אחראי השיבוצים או מ"מ אחר מאשר אותה';
    end if;
    if new.status = 'rejected' and nullif(btrim(new.decision_reason), '') is null then
      raise exception 'כתוב למה ההיעדרות נדחתה';
    end if;
    new.decided_by := auth.uid();
    new.decided_at := now();
  end if;
  return new;
end $$;
drop trigger if exists absences_decide on absences;
create trigger absences_decide before update of status on absences
  for each row execute function app.absence_decide();

-- an approved absence after the schedule was published frees his duties in it, like an approved exemption
create or replace function app.release_for_absence(p_absence uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ab   absences;
  a    record;
  res  uuid;
  n    int := 0;
  from_unit int;
  note text;
begin
  select * into ab from absences where id = p_absence;
  if ab.status <> 'active' then return 0; end if;
  note := 'היעדרות שאושרה אחרי הפרסום';
  for a in
    select x.id, x.role, x.slot_id, sl.starts_at
    from assignments x
    join slots sl on sl.id = x.slot_id and sl.cancelled_at is null
    join cycles c on c.id = sl.cycle_id and c.status = 'published'
    where x.soldier_id = ab.soldier_id
      and x.status in ('assigned', 'reserve_idle')
      and sl.ends_at > now()
      and sl.starts_at < ab.ends_at and sl.ends_at > ab.starts_at
  loop
    if a.role = 'reserve' then
      update assignments set status = 'dropped', manual_reason = note, received_via = 'system', received_at = now()
       where id = a.id;
    else
      from_unit := greatest(0, (ab.starts_at at time zone app.tz())::date - (a.starts_at at time zone app.tz())::date);
      select id into res from assignments
       where slot_id = a.slot_id and role = 'reserve' and status = 'reserve_idle' and soldier_id <> ab.soldier_id
       order by (paired_assignment_id = a.id) desc nulls last, created_at
       limit 1;
      if res is not null then
        perform app.activate_reserve_core(res, a.id, from_unit, note);
      else
        update assignments set status = 'dropped', points = 0, normalized_points = 0, weekend_units = 0,
               manual_reason = note || ' – אין עתודה', received_via = 'system', received_at = now()
         where id = a.id;
      end if;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- after the decision: the employee hears, and an approval frees his published duties
create or replace function app.on_absence_decided() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare tname text;
        line text;
begin
  if not (old.status = 'pending' and new.status in ('active', 'rejected')) then return null; end if;
  select name into tname from absence_types where id = new.absence_type_id;
  line := tname || ', ' || to_char(new.starts_at at time zone app.tz(), 'DD/MM') || '–'
       || to_char((new.ends_at - interval '1 microsecond') at time zone app.tz(), 'DD/MM');
  perform app.notify_soldier(new.soldier_id, 'absence_decided',
    case when new.status = 'active' then 'ההיעדרות אושרה' else 'ההיעדרות נדחתה' end,
    line || case when new.status = 'rejected' then '. ' || new.decision_reason else '' end,
    '/requests', jsonb_build_object('absence_id', new.id));
  if new.status = 'active' then perform app.release_for_absence(new.id); end if;
  return null;
end $$;
drop trigger if exists absence_decided_notify on absences;
create trigger absence_decided_notify after update of status on absences
  for each row execute function app.on_absence_decided();

-- a new one waiting: those who decide hear about it
create or replace function app.on_absence_request() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare so soldiers;
        line text;
        r record;
begin
  if new.status <> 'pending' or (tg_op = 'UPDATE' and old.status = 'pending') then return null; end if;
  select * into so from soldiers where id = new.soldier_id;
  line := so.full_name || ': אחר, ' || to_char(new.starts_at at time zone app.tz(), 'DD.MM') || '–'
       || to_char((new.ends_at - interval '1 microsecond') at time zone app.tz(), 'DD.MM')
       || ' (' || ((new.ends_at at time zone app.tz())::date - (new.starts_at at time zone app.tz())::date) || ' ימים)';
  for r in select * from app.request_alert_users(so.gaf_id) where not info_only loop
    continue when r.user_id = auth.uid();
    insert into notifications (recipient_user_id, type, payload)
    values (r.user_id, 'absence_request',
            jsonb_build_object('title', 'היעדרות מעל 7 ימים – ' || so.full_name, 'body', line,
                               'url', '/cycle/constraints?tab=absences', 'absence_id', new.id));
  end loop;
  return null;
end $$;
drop trigger if exists absence_request_alert on absences;
create trigger absence_request_alert after insert or update of status, starts_at, ends_at on absences
  for each row execute function app.on_absence_request();

CREATE OR REPLACE FUNCTION public.my_requests()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with me as (select app.my_soldier() as id)
  select case when (select id from me) is null then null else jsonb_build_object(
    'exemptions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'type', t.name, 'start_date', e.start_date, 'end_date', e.end_date, 'status', e.status,
        'is_urgent', e.is_urgent, 'mine', e.source = 'soldier', 'decision_reason', e.decision_reason, 'created_at', e.created_at)
        order by e.start_date desc)
      from exemptions e join exemption_types t on t.id = e.exemption_type_id
      where e.soldier_id = (select id from me) and e.end_date >= current_date - 30 and e.source <> 'computed'), '[]'),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'day', b.day, 'reason', b.reason, 'mine', b.received_via = 'system' and b.on_behalf_of is null,
                                                            'open', app.self_entry_open(b.day)) order by b.day)
      from date_blocks b where b.soldier_id = (select id from me) and b.status = 'active' and b.day >= current_date - 30), '[]'),
    'absences', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'type', t.name, 'reason', a.reason, 'starts_at', a.starts_at, 'ends_at', a.ends_at,
                                                              'mine', a.received_via = 'system' and a.on_behalf_of is null,
                                                              'open', app.self_entry_open((a.starts_at at time zone app.tz())::date),
                                                              'status', a.status, 'decision_reason', a.decision_reason) order by a.starts_at)
      from absences a join absence_types t on t.id = a.absence_type_id
      where a.soldier_id = (select id from me) and a.status in ('active', 'pending', 'rejected') and a.ends_at >= now() - interval '30 days'), '[]')
  ) end
$function$;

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
                                                           'status', case when a.status = 'pending' then 'pending' else 'approved' end,
                                                           'partial', false) order by a.starts_at)
                       from absences a left join absence_types at on at.id = a.absence_type_id
                       where a.soldier_id = sid and a.status in ('active', 'pending')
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
end $function$;

CREATE OR REPLACE FUNCTION public.unit_kpis(p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c cycles;
  today date := (now() at time zone app.tz())::date;
  out jsonb;
  n text;
begin
  if p_mine then
    if cardinality(app.frame_gafs()) = 0 then raise exception 'permission denied' using errcode = '42501'; end if;
  else
    perform app.require_unit_numbers();
  end if;
  select * into c from cycles where end_date >= today order by start_date limit 1;

  out := '{}'::jsonb;
  foreach n in array array['active', 'mandatory', 'career', 'range_expired', 'range_soon', 'in_training'] loop
    out := out || jsonb_build_object(n, (select count(*) from app.dashboard_set(n, p_mine)));
  end loop;
  out := out || jsonb_build_object(
    'new_in_cycle', case when c.id is null then null else (select count(*) from app.dashboard_set('new_in_cycle', p_mine)) end,
    'to_career', case when c.id is null then null else (select count(*) from app.dashboard_set('to_career', p_mine)) end);
  -- who actually uses the system: accounts, and who signed in lately
  out := out || (select jsonb_build_object(
      'users', count(*),
      'users_7d', count(*) filter (where u.last_login_at > now() - interval '7 days'),
      'users_30d', count(*) filter (where u.last_login_at > now() - interval '30 days'))
    from app_users u where not u.is_locked and u.deleted_at is null
      and (not p_mine or (u.soldier_id is not null and app.in_frame(u.soldier_id))));

  if c.id is null then return out; end if;
  return out || jsonb_build_object(
    'cycle', jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                'published', c.status in ('published', 'closed'), 'status', c.status),
    -- exemptions of the tiles' cycle: what אילוצים › פטורים shows for that cycle, by status
    'exemptions_approved', (select count(*) from exemptions e
                             where e.status = 'approved' and e.start_date <= c.end_date and e.end_date >= c.start_date
                               and (not p_mine or app.in_frame(e.soldier_id))),
    'exemptions_pending', (select count(*) from exemptions e
                            where e.status = 'pending' and e.start_date <= c.end_date and e.end_date >= c.start_date
                              and (not p_mine or app.in_frame(e.soldier_id))),
    'absences_pending', (select count(*) from absences a
                          where a.status = 'pending' and (a.starts_at at time zone app.tz())::date <= c.end_date
                            and ((a.ends_at - interval '1 microsecond') at time zone app.tz())::date >= c.start_date
                            and (not p_mine or app.in_frame(a.soldier_id))),
    'exemptions_urgent', (select count(*) from exemptions e
                           where e.status = 'pending' and e.is_urgent and e.start_date <= c.end_date and e.end_date >= c.start_date
                             and (not p_mine or app.in_frame(e.soldier_id))),
    'exemptions_by_soldiers', (select count(*) from exemptions e
                                where e.status = 'pending' and e.source = 'soldier' and e.start_date <= c.end_date and e.end_date >= c.start_date
                                  and (not p_mine or app.in_frame(e.soldier_id))),
    -- call-ups: a reserve that was activated, and a special call-up duty
    'callups_reserve', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                         where sl.cycle_id = c.id and a.status = 'reserve_activated'
                           and (not p_mine or app.in_frame(a.soldier_id))),
    'callups_special', (select count(*) from assignments a join slots sl on sl.id = a.slot_id join task_types t on t.id = sl.task_type_id
                         where sl.cycle_id = c.id and t.is_special and a.role = 'performer'
                           and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out')
                           and (not p_mine or app.in_frame(a.soldier_id))),
    'manual_changes', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                        where sl.cycle_id = c.id and a.source = 'manual'
                          and (not p_mine or app.in_frame(a.soldier_id))),
    'swaps', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
               where sl.cycle_id = c.id and r.status = 'approved'
                 and (not p_mine or app.in_frame(a.soldier_id))));
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_my_absence(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare sid uuid := app.require_my_soldier(); a absences;
begin
  select * into a from absences where id = p_id and soldier_id = sid and status in ('active', 'pending');
  if not found then raise exception 'ההיעדרות לא נמצאה'; end if;
  if a.received_via is distinct from 'system' or a.on_behalf_of is not null then raise exception 'את ההיעדרות הזו הזין אחראי השיבוצים – לשינוי פנה אליו'; end if;
  if not app.self_entry_open((a.starts_at at time zone app.tz())::date) then raise exception 'איסוף האילוצים למחזור הזה נסגר. לשינוי פנה לאחראי השיבוצים'; end if;
  update absences set status = 'cancelled', cancelled_by = auth.uid(), cancel_reason = 'בוטל על ידי העובד' where id = p_id;
end $function$;

-- the employee's form knows "אחר" may run longer with approval
CREATE OR REPLACE FUNCTION public.my_input_options()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case when app.my_soldier() is null then null else jsonb_build_object(
    'exemption_types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                                                                     'requires_duty_list', t.requires_duty_list) order by t.name)
                                 from exemption_types t where t.auto_rule is null and t.is_active), '[]'),
    'eligible_tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.name)
                                from task_types t where t.id = any(app.eligible_task_types(app.my_soldier()))), '[]'),
    'absence_types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                                                                   'requires_reason', t.requires_reason,
                                                                   'max_days', t.max_days, 'max_per_cycle', t.max_per_cycle,
                                                                   'approval_over_max', t.approval_over_max) order by t.name)
                               from absence_types t where not t.requires_approval), '[]'),
    'block_quota_per_month', coalesce((app.setting('block_quota_per_month') #>> '{}')::int, 1),
    'cycles', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                                            'deadline', c.exemption_deadline,
                                                            'published', c.status in ('published', 'closed'), 'published_at', c.published_at,
                                                            'open', c.status not in ('published', 'closed')
                                                                    and (c.exemption_deadline is null or c.exemption_deadline > now()))
                                         order by c.start_date)
                        from cycles c where c.end_date >= current_date), '[]')
  ) end
$function$;
