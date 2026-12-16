-- 3.9.0: a try to swap that did not end in a request. The employee sees why in the swap window, but
-- nothing was kept, so the duty coordinator could not know who tried and could not. Kept now:
--   error      – the window or the request was refused (less than 24 hours before, an open request…)
--   no_options – the window found no one who can take it (handover) or no fitting trade (mutual)
--   abandoned  – he opened the window, there were options, and he closed it without asking
-- Only the employee's own duty; the reason is the app's own message – nothing typed.
create table if not exists swap_attempts (
  id                bigint generated always as identity primary key,
  at                timestamptz not null default now(),
  soldier_id        uuid not null references soldiers(id) on delete cascade,
  assignment_id     uuid references assignments(id) on delete set null,
  cycle_id          uuid references cycles(id) on delete cascade,
  target_soldier_id uuid references soldiers(id) on delete set null,
  kind              text not null check (kind in ('error', 'no_options', 'abandoned')),
  tab               text check (tab in ('handover', 'mutual')),
  reason            text
);
create index if not exists swap_attempts_cycle on swap_attempts (cycle_id, at desc);
create index if not exists swap_attempts_soldier on swap_attempts (soldier_id, at desc);
alter table swap_attempts enable row level security;
revoke all on swap_attempts from anon, authenticated;

create or replace function public.log_swap_attempt(p_assignment uuid, p_kind text, p_tab text default null,
                                                   p_target uuid default null, p_reason text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me uuid := app.my_soldier();
  cy uuid;
begin
  -- not for one viewing as an employee, and only on his own duty
  if me is null or app.viewing_as() is not null then return; end if;
  if p_kind not in ('error', 'no_options', 'abandoned') then return; end if;
  select sl.cycle_id into cy from assignments a join slots sl on sl.id = a.slot_id
   where a.id = p_assignment and a.soldier_id = me;
  if not found then return; end if;
  -- the same thing again within 10 minutes is one try; at most 40 a day
  if exists (select 1 from swap_attempts s where s.soldier_id = me and s.assignment_id = p_assignment
             and s.kind = p_kind and s.reason is not distinct from left(p_reason, 200)
             and s.at > now() - interval '10 minutes') then return; end if;
  if (select count(*) from swap_attempts s where s.soldier_id = me and s.at > now() - interval '1 day') >= 40 then return; end if;
  insert into swap_attempts (soldier_id, assignment_id, cycle_id, target_soldier_id, kind, tab, reason)
  values (me, p_assignment, cy, p_target, p_kind,
          case when p_tab in ('handover', 'mutual') then p_tab end, left(p_reason, 200));
end $$;
revoke all on function public.log_swap_attempt(uuid, text, text, uuid, text) from public;
grant execute on function public.log_swap_attempt(uuid, text, text, uuid, text) to authenticated;

-- Did he ask after all? A try is "not managed" when no request of his on that duty came after it.
create or replace function app.swap_attempt_managed(s swap_attempts) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from swap_requests r where r.assignment_id = s.assignment_id
                 and r.requested_by = s.soldier_id and r.created_at >= s.at)
$$;

-- The tries of a cycle for the dashboard – who sees the employee sees his tries.
create or replace function public.swap_attempts_log(p_cycle uuid)
returns table (at timestamptz, soldier_id uuid, name text, task text, starts_at timestamptz, kind text, tab text,
               target text, reason text, managed boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_reader();
  return query
  select s.at, s.soldier_id, so.full_name, t.name, sl.starts_at, s.kind, s.tab, tg.full_name, s.reason,
         app.swap_attempt_managed(s)
  from swap_attempts s
  join soldiers so on so.id = s.soldier_id
  left join assignments a on a.id = s.assignment_id left join slots sl on sl.id = a.slot_id
  left join task_types t on t.id = sl.task_type_id
  left join soldiers tg on tg.id = s.target_soldier_id
  where s.cycle_id = p_cycle and app.sees_soldier(s.soldier_id)
  order by s.at desc;
end $$;
revoke all on function public.swap_attempts_log(uuid) from public;
grant execute on function public.swap_attempts_log(uuid) to authenticated;

-- the dashboard: duties tried and not managed
CREATE OR REPLACE FUNCTION public.unit_kpis(p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  fg_ uuid[] := case when p_mine then app.frame_gafs() else '{}'::uuid[] end;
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
      and (not p_mine or (u.soldier_id is not null and app.in_gafs(u.soldier_id, fg_))));

  if c.id is null then return out; end if;
  return out || jsonb_build_object(
    'cycle', jsonb_build_object('id', c.id, 'name', c.name, 'start_date', c.start_date, 'end_date', c.end_date,
                                'published', c.status in ('published', 'closed'), 'status', c.status),
    -- exemptions of the tiles' cycle: what אילוצים › פטורים shows for that cycle, by status
    'exemptions_approved', (select count(*) from exemptions e
                             where e.status = 'approved' and e.start_date <= c.end_date and e.end_date >= c.start_date
                               and (not p_mine or app.in_gafs(e.soldier_id, fg_))),
    'exemptions_pending', (select count(*) from exemptions e
                            where e.status = 'pending' and e.start_date <= c.end_date and e.end_date >= c.start_date
                              and (not p_mine or app.in_gafs(e.soldier_id, fg_))),
    -- every one still waiting, not only the current cycle's (3.4.4): one for a later cycle, or for
    -- dates with no cycle yet, waits for a decision just the same
    'absences_pending', (select count(*) from absences a
                          where a.status = 'pending' and a.ends_at > now()
                            and (not p_mine or app.in_gafs(a.soldier_id, fg_))),
    'exemptions_urgent', (select count(*) from exemptions e
                           where e.status = 'pending' and e.is_urgent and e.start_date <= c.end_date and e.end_date >= c.start_date
                             and (not p_mine or app.in_gafs(e.soldier_id, fg_))),
    'exemptions_by_soldiers', (select count(*) from exemptions e
                                where e.status = 'pending' and e.source = 'soldier' and e.start_date <= c.end_date and e.end_date >= c.start_date
                                  and (not p_mine or app.in_gafs(e.soldier_id, fg_))),
    -- call-ups: a reserve that was activated, and a special call-up duty
    'callups_reserve', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                         where sl.cycle_id = c.id and a.status = 'reserve_activated'
                           and (not p_mine or app.in_gafs(a.soldier_id, fg_))),
    'callups_special', (select count(*) from assignments a join slots sl on sl.id = a.slot_id join task_types t on t.id = sl.task_type_id
                         where sl.cycle_id = c.id and t.is_special and a.role = 'performer'
                           and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out')
                           and (not p_mine or app.in_gafs(a.soldier_id, fg_))),
    'manual_changes', (select count(*) from assignments a join slots sl on sl.id = a.slot_id
                        where sl.cycle_id = c.id and a.source = 'manual'
                          and (not p_mine or app.in_gafs(a.soldier_id, fg_))),
    'swaps', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
               where sl.cycle_id = c.id and r.status = 'approved'
                 and (not p_mine or app.in_gafs(a.soldier_id, fg_))),
    -- 3.5.3: swap requests of the cycle still open (waiting for the other employee), and turned down or cancelled
    'swaps_open', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                    where sl.cycle_id = c.id and r.status in ('open', 'pending_peer', 'pending_approval') and sl.starts_at > now()
                      and (not p_mine or app.in_gafs(r.requested_by, fg_) or coalesce(app.in_gafs(r.target_soldier_id, fg_), false))),
    'swaps_closed', (select count(*) from swap_requests r join assignments a on a.id = r.assignment_id join slots sl on sl.id = a.slot_id
                      where sl.cycle_id = c.id and r.status in ('rejected', 'cancelled')
                        and (not p_mine or app.in_gafs(r.requested_by, fg_) or coalesce(app.in_gafs(r.target_soldier_id, fg_), false))),
    -- 3.9.0: employees' duties they tried to swap and did not manage (no request of theirs after the try)
    'swap_tries', (select count(distinct (s.soldier_id, s.assignment_id)) from swap_attempts s
                    where s.cycle_id = c.id and not app.swap_attempt_managed(s)
                      and (not p_mine or app.in_gafs(s.soldier_id, fg_))))
  || (select jsonb_build_object(
       -- 3.5.3: duties added after the cycle was published (slots.created_at; older slots have none)
       'added', count(*),
       'added_surprise', count(*) filter (where sl.is_surprise),
       'added_special', count(*) filter (where t.is_special))
     from slots sl join task_types t on t.id = sl.task_type_id
     where sl.cycle_id = c.id and sl.cancelled_at is null and sl.created_at > c.published_at
       and (not p_mine or exists (select 1 from assignments a where a.slot_id = sl.id and app.in_gafs(a.soldier_id, fg_)
                                     and a.status not in ('draft', 'dropped', 'cancelled_approved', 'swapped_out'))))
  || (select jsonb_build_object(
       -- 3.5.10: coming duties of the cycle without "ראיתי" – performers; reserves apart
       'unacked', count(*) filter (where a.role = 'performer'),
       'unacked_soldiers', count(distinct a.soldier_id) filter (where a.role = 'performer'),
       'unacked_72h', count(*) filter (where a.role = 'performer' and sl.starts_at < now() + interval '72 hours'),
       'unacked_reserves', count(*) filter (where a.role = 'reserve'))
     from assignments a join slots sl on sl.id = a.slot_id and sl.cancelled_at is null
     where sl.cycle_id = c.id and c.status = 'published' and a.acked_at is null
       and a.status in ('assigned', 'reserve_idle') and sl.starts_at > now()
       and (not p_mine or app.in_gafs(a.soldier_id, fg_)));
end $function$;
