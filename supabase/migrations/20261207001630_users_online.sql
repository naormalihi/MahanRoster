-- 3.5.4 – "מחוברים עכשיו" on the dashboard, with no extra request.
--
-- * user_presence: when each account last had the app open on screen. Its own table, without triggers:
--   no audit row and no live-refresh bump per beat.
-- * data_version() – which every open screen already calls every 15 s while visible – stamps it,
--   at most once a minute.
-- * unit_kpis.users_online and dashboard_set('online'): seen in the last 5 minutes.
-- * the audit of app_users skips the sign-in stamp alone (last_login_at): every app load wrote a row.

create table if not exists user_presence (
  user_id uuid primary key references app_users(id) on delete cascade,
  seen_at timestamptz not null default now()
);
alter table user_presence enable row level security;
revoke all on user_presence from anon, authenticated;

create or replace function public.data_version() returns bigint
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then
    insert into user_presence (user_id, seen_at) select auth.uid(), now()
      where exists (select 1 from app_users where id = auth.uid())
    on conflict (user_id) do update set seen_at = excluded.seen_at
      where user_presence.seen_at < now() - interval '1 minute';
  end if;
  return (select last_value from app.data_version_seq);
end $$;

drop trigger if exists app_users_audit on public.app_users;
create trigger app_users_audit after insert or delete on public.app_users
  for each row execute function app.audit();
create trigger app_users_audit_upd after update on public.app_users
  for each row when ((to_jsonb(old) - 'last_login_at') is distinct from (to_jsonb(new) - 'last_login_at'))
  execute function app.audit();

CREATE OR REPLACE FUNCTION app.dashboard_set(p_key text, p_mine boolean DEFAULT false)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  today date := (now() at time zone app.tz())::date;
  grace int := coalesce((app.setting('grace_days') #>> '{}')::int, 0);
  k cycles;   -- the tiles' cycle: today's, or the next one
  p cycles;   -- the load cards' cycle: the published one of today, else the latest published
  arg text := split_part(p_key, ':', 2);
begin
  select * into k from cycles where end_date >= today order by start_date limit 1;
  select * into p from cycles where status in ('published', 'closed')
   order by (current_date between start_date and end_date) desc, start_date desc limit 1;

  if p_key in ('active', 'mandatory', 'career', 'with_account', 'online', 'new_in_cycle', 'in_training', 'to_career', 'range_expired', 'range_soon') then
    return query
      select s.id from soldiers s
      where s.is_active and (s.release_date is null or s.release_date >= today)
        and (not p_mine or app.in_frame(s.id))
        and case p_key
          when 'active' then true
          when 'mandatory' then app.service_on(s.career_start_date, s.service_type, today) = 'mandatory'
          when 'career' then app.service_on(s.career_start_date, s.service_type, today) = 'career'
          when 'with_account' then exists (select 1 from app_users u join user_roles r on r.user_id = u.id and r.role = 'soldier'
                                           where u.soldier_id = s.id)
          when 'online' then exists (select 1 from app_users u join user_presence pr on pr.user_id = u.id
                                     where u.soldier_id = s.id and u.deleted_at is null and pr.seen_at > now() - interval '5 minutes')
          when 'in_training' then s.unit_join_date is not null and s.unit_join_date + grace > today
          when 'new_in_cycle' then k.id is not null and s.unit_join_date is not null
                                   and s.unit_join_date + grace > k.start_date and s.unit_join_date <= k.end_date
          when 'to_career' then k.id is not null and s.career_start_date between k.start_date and k.end_date
          when 'range_expired' then s.range_valid_until < today
          when 'range_soon' then s.range_valid_until between today and today + 30
        end;
  elsif p_key like 'gaf:%' then
    return query
      select s.id from soldiers s
      where s.is_active and s.gaf_id::text = arg and (not p_mine or app.in_frame(s.id));
  elsif p_key like 'pop:%' or p_key like 'pop0:%' then
    if p.id is null then return; end if;
    return query
      select sn.soldier_id from cycle_soldier_snapshot sn
      where sn.cycle_id = p.id and sn.service_type::text = arg
        and (not p_mine or app.in_frame(sn.soldier_id))
        and (p_key like 'pop:%' or (
              select coalesce(sum(a.normalized_points) filter (where app.performs(a.role, a.status)), 0)
              from assignments a join slots sl on sl.id = a.slot_id
              where a.soldier_id = sn.soldier_id and sl.cycle_id = p.id and sl.cancelled_at is null
                and a.status not in ('draft', 'dropped', 'swapped_out', 'cancelled_approved')) = 0);
  elsif p_key = 'all' then
    -- everyone (also not active): what a gaf commander's exemption and request numbers count
    return query select s.id from soldiers s where not p_mine or app.in_frame(s.id);
  else
    raise exception 'unknown key %', p_key;
  end if;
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
      'users_30d', count(*) filter (where u.last_login_at > now() - interval '30 days'),
      -- 3.5.4: the app open on a screen in the last 5 minutes (data_version, every 15 s while visible)
      'users_online', count(*) filter (where exists (select 1 from user_presence pr where pr.user_id = u.id
                                                     and pr.seen_at > now() - interval '5 minutes')))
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
    -- every one still waiting, not only the current cycle's (3.4.4): one for a later cycle, or for
    -- dates with no cycle yet, waits for a decision just the same
    'absences_pending', (select count(*) from absences a
                          where a.status = 'pending' and a.ends_at > now()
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
                 and (not p_mine or app.in_frame(a.soldier_id))),
    -- 3.5.3: swap requests of the cycle still open (waiting for the other employee), and turned down or cancelled
    'swaps_open', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                    where sl.cycle_id = c.id and r.status in ('open', 'pending_peer', 'pending_approval') and sl.starts_at > now()
                      and (not p_mine or app.in_frame(r.requested_by) or coalesce(app.in_frame(r.target_soldier_id), false))),
    'swaps_closed', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                      where sl.cycle_id = c.id and r.status in ('rejected', 'cancelled')
                        and (not p_mine or app.in_frame(r.requested_by) or coalesce(app.in_frame(r.target_soldier_id), false))))
  || (select jsonb_build_object(
       -- 3.5.3: duties added after the cycle was published (slots.created_at; older slots have none)
       'added', count(*),
       'added_surprise', count(*) filter (where sl.is_surprise),
       'added_special', count(*) filter (where t.is_special))
     from slots sl join task_types t on t.id = sl.task_type_id
     where sl.cycle_id = c.id and sl.cancelled_at is null and sl.created_at > c.published_at
       and (not p_mine or exists (select 1 from assignments a where a.slot_id = sl.id and app.in_frame(a.soldier_id)
                                     and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out'))));
end $function$;
